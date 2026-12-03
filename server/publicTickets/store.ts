import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createClient, type Client } from '@libsql/client';
import { tursoConnectionConfig, tursoSnapshotWriteConfig } from '../runtimeEnvironment.js';
import {
  parsePublicTicketArchive, parsePublicTicketSummary, type StoredPublicTicketArchive, type StoredPublicTicketSummary,
} from '../../src/utils/publicTicketSnapshot.js';

const archiveId = 'public-settled-tickets-v1';
const summaryId = 'public-settled-ticket-summary-v1';
const MAX_ARCHIVE_BYTES = 3_900_000; // Within Vercel function body cap.
const MAX_SUMMARY_BYTES = 300_000;
const MAX_COMPRESSED_BYTES = 700_000; // Strictly below existing Turso row payload allowance.
const compressionPrefix = 'gzip:';
type Row = {payload:string; version:string};
let readClient: Client | undefined;
let writeClient: Client | undefined;
let readCache = new Map<string, { expires: number; value: Promise<Row | null> }>();

function requireReadClient() {
  if (readClient) return readClient;
  const config = tursoConnectionConfig();
  if (!config.configured) throw new Error('Public ticket cache not configured.');
  return readClient = createClient({
    url:config.url!,authToken:config.authToken!, fetch:(input,init) => fetch(input,{...init,
      signal:init?.signal ? AbortSignal.any([init.signal,AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000)}),
  });
}

function requireWriteClient() {
  if (writeClient) return writeClient;
  const read = tursoConnectionConfig(), write = tursoSnapshotWriteConfig();
  if (!read.configured || !write.configured || read.url !== write.url) throw new Error('Snapshot write target is not configured.');
  return writeClient = createClient({
    url:write.url!,authToken:write.authToken!, fetch:(input,init) => fetch(input,{...init,
      signal:init?.signal ? AbortSignal.any([init.signal,AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000)}),
  });
}

async function readRow(id:string):Promise<Row|null> {
  const result = await requireReadClient().execute({
    sql:'SELECT payload, version FROM fa_public_snapshots WHERE id = ?',args:[id],
  });
  const row = result.rows[0];
  return row && typeof row.payload === 'string' && typeof row.version === 'string' ? {payload:row.payload,version:row.version} : null;
}

function cachedRow(id:string) {
  const now = Date.now();
  const cached = readCache.get(id);
  if (cached && cached.expires > now) return cached.value;
  const value = readRow(id).catch(() => {
    // Ten seconds of negative caching also prevents a visitor stampede on a
    // failed shared store. Static last-known values remain a client fallback.
    readCache.set(id,{expires:Date.now()+10_000,value:Promise.resolve(null)});
    return null;
  });
  readCache.set(id,{expires:now+60_000,value});
  return value;
}

export function encodePublicTicketArchive(value:StoredPublicTicketArchive) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > MAX_ARCHIVE_BYTES) throw new Error('Public ticket archive exceeds response budget.');
  const body = gzipSync(json);
  if (body.length > MAX_COMPRESSED_BYTES) throw new Error('Public ticket archive exceeds storage budget.');
  return compressionPrefix + body.toString('base64');
}

export function decodePublicTicketArchive(payload:string):unknown {
  if (!payload.startsWith(compressionPrefix) || payload.length > 2 * MAX_COMPRESSED_BYTES)
    throw new Error('Invalid public ticket archive encoding.');
  return JSON.parse(gunzipSync(Buffer.from(payload.slice(compressionPrefix.length),'base64'), {
    maxOutputLength:MAX_ARCHIVE_BYTES,
  }).toString('utf8'));
}

export async function readPublishedTicketArchive() {
  const row = await cachedRow(archiveId);
  return row ? parsePublicTicketArchive(decodePublicTicketArchive(row.payload)) : null;
}
export async function readPublishedTicketSummary() {
  const row = await cachedRow(summaryId);
  if (!row || Buffer.byteLength(row.payload) > MAX_SUMMARY_BYTES) return null;
  return parsePublicTicketSummary(JSON.parse(row.payload));
}

export const readCurrentTicketArchive = async () => {
  const row = await readRow(archiveId);
  if (!row) return null;
  const raw = decodePublicTicketArchive(row.payload) as StoredPublicTicketArchive;
  const safe = parsePublicTicketArchive(raw);
  if (!safe || !Number.isInteger(raw.sourceVersion) || raw.sourceVersion < 1 || !raw.sourceMonths
    || !Object.entries(raw.sourceMonths).every(([key,version]) => /^\d{4}-(0[1-9]|1[0-2])$/.test(key) && Number.isInteger(version) && version > 0)
    || !Number.isFinite(Date.parse(raw.lastFullAt))) throw new Error('Stored public ticket archive is invalid.');
  return { version: row.version, archive: { ...raw, tips:safe.tips } };
};

export async function publishTicketSnapshots(archive:StoredPublicTicketArchive, summary:StoredPublicTicketSummary, expected:string|null) {
  const archivePayload = encodePublicTicketArchive(archive), summaryPayload = JSON.stringify(summary);
  if (Buffer.byteLength(summaryPayload) > MAX_SUMMARY_BYTES || !parsePublicTicketSummary(summary) || !parsePublicTicketArchive(archive))
    throw new Error('Public ticket publication failed validation.');
  const version = createHash('sha256').update(archivePayload).update(summaryPayload).digest('hex');
  const transaction = await requireWriteClient().transaction('write');
  try {
    const current = await transaction.execute({
      sql:'SELECT version FROM fa_public_snapshots WHERE id = ?',args:[archiveId],
    });
    if ((current.rows[0]?.version ?? null) !== expected) throw new Error('Public ticket cache changed; not overwritten.');
    const upsert = 'INSERT INTO fa_public_snapshots(id,version,updated_at,payload) VALUES(?,?,?,?)'
      + ' ON CONFLICT(id) DO UPDATE SET version=excluded.version,updated_at=excluded.updated_at,payload=excluded.payload';
    await transaction.execute({sql:upsert,args:[archiveId,version,archive.generatedAt,archivePayload]});
    await transaction.execute({sql:upsert,args:[summaryId,version,archive.generatedAt,summaryPayload]});
    await transaction.commit();
  } catch (error) {
    try { await transaction.rollback(); } catch { /* Preserve the original error. */ }
    throw error;
  }
  readCache = new Map();
  const [checkedArchive,checkedSummary] = await Promise.all([readRow(archiveId),readRow(summaryId)]);
  if (checkedArchive?.version !== version || checkedSummary?.version !== version
    || parsePublicTicketArchive(decodePublicTicketArchive(checkedArchive.payload))?.count !== archive.count
    || parsePublicTicketSummary(JSON.parse(checkedSummary.payload))?.count !== archive.count)
    throw new Error('Published ticket snapshots were not verified with the read role.');
  return version;
}
