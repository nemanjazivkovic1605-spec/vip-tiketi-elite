import type { Firestore } from 'firebase-admin/firestore';
import { FieldPath } from 'firebase-admin/firestore';
import { type Tip, TicketStatus } from '../../src/types.js';
import { buildStatsMonth, buildStatsSummary, entryOrderKey, statsEntry, STATS_SCHEMA, STATS_SUMMARY_PATH } from '../../src/utils/publicStats.js';
import {
  PUBLIC_TICKET_FULL_LIMIT, PUBLIC_TICKET_INCREMENTAL_LIMIT, PUBLIC_TICKET_SNAPSHOT_SCHEMA, priorTicketSnapshotDay,
  sanitizePublicTicketArchive, ticketSnapshotDay, type StoredPublicTicketArchive, type StoredPublicTicketSummary,
} from '../../src/utils/publicTicketSnapshot.js';

export type TicketSnapshotMode = 'dry-run' | 'incremental' | 'full';
type SourceRevision = { version: number; months: Record<string, number>; counts: Record<string, number> };
export type PublicTicketRefreshSource = {
  revision(): Promise<SourceRevision>;
  documents(limit: number, month?: string): Promise<unknown[]>;
};
export type PublicTicketSnapshotPlan =
  | { outcome: 'no-bootstrap' | 'budget-reached'; fetched: number; skipped: number }
  | { outcome: 'unchanged'; fetched: 0; count: number; generatedAt: string; latestTicketDate: string }
  | { outcome: 'ready'; archive: StoredPublicTicketArchive; summary: StoredPublicTicketSummary; fetched: number;
      created: number; updated: number; unchanged: number; removed: number; skipped: number };

const isMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const strongRevision = (data: unknown): SourceRevision => {
  const value = data as { schemaVersion?: number; version?: number; months?: Record<string, { version?: number; groups?: { all?: {count?:number} } }> } | undefined;
  if (value?.schemaVersion !== STATS_SCHEMA || !Number.isInteger(value.version) || Number(value.version) < 1
    || !value.months || typeof value.months !== 'object' || Array.isArray(value.months)) throw new Error('Missing public projection revision.');
  const pairs = Object.entries(value.months).sort(([a], [b]) => a.localeCompare(b));
  if (pairs.length > 120 || pairs.some(([key, month]) => !isMonth(key) || !Number.isInteger(month?.version) || Number(month.version) < 1
    || !Number.isInteger(month.groups?.all?.count) || Number(month.groups?.all?.count) < 0))
    throw new Error('Invalid public projection revision.');
  return { version: value.version!, months: Object.fromEntries(pairs.map(([key, month]) => [key, month.version!])),
    counts: Object.fromEntries(pairs.map(([key, month]) => [key, month.groups!.all!.count!])) };
};
const sameRevision = (first: SourceRevision, second: SourceRevision) => first.version === second.version
  && JSON.stringify(first.months) === JSON.stringify(second.months) && JSON.stringify(first.counts) === JSON.stringify(second.counts);
const nextMonth = (month: string) => {
  const [year, numericMonth] = month.split('-').map(Number);
  return new Date(Date.UTC(year, numericMonth, 1)).toISOString().slice(0, 7) + '-01';
};

// No private collection queries, even on a privileged/authorized worker.
export const createPublicTicketRefreshSource = (db: Firestore): PublicTicketRefreshSource => ({
  revision: async () => strongRevision((await db.doc(STATS_SUMMARY_PATH).get()).data()),
  documents: async (limit, month) => {
    const collection = db.collection('publicStatsTickets');
    const query = month
      ? collection.where('date', '>=', month + '-01').where('date', '<', nextMonth(month)).orderBy('date')
      : collection.orderBy(FieldPath.documentId());
    const snapshot = await query.limit(limit).get();
    return snapshot.docs.map(document => ({ ...document.data(), id: document.id }));
  },
});

function summarizePublicTickets(archive: StoredPublicTicketArchive, day: string): StoredPublicTicketSummary {
  const ledgers = new Map<string, Record<string, NonNullable<ReturnType<typeof statsEntry>>>>();
  for (const tip of archive.tips) {
    const entry = statsEntry(tip);
    if (!entry) continue;
    const key = entry.date.slice(0, 7);
    if (!ledgers.has(key)) ledgers.set(key, Object.create(null));
    ledgers.get(key)![entry.id] = entry;
  }
  const months = Object.fromEntries([...ledgers].sort(([a],[b]) => b.localeCompare(a)).map(([key, entries]) =>
    [key, buildStatsMonth(entries, archive.sourceMonths[key] || 1)]));
  const compactMonths = Object.fromEntries(Object.entries(months).map(([key, month]) =>
    [key, {groups: month.groups, version: month.version}]));
  const stats = buildStatsSummary(compactMonths, archive.sourceVersion, archive.generatedAt);
  // The per-month version/sequence data is only needed while building stats.
  stats.months = {};
  const yesterday = priorTicketSnapshotDay(day);
  const winner = archive.tips.find(tip => tip.date === yesterday && tip.status === TicketStatus.WON);
  return {
    schemaVersion: PUBLIC_TICKET_SNAPSHOT_SCHEMA, generatedAt: archive.generatedAt, latestTicketDate: archive.latestTicketDate,
    count: archive.count, stats, recentTips: archive.tips.slice(0, 5), yesterdayWonOdds: winner?.totalOdds ?? null, day,
  };
}

export async function preparePublicTicketSnapshot(mode: Exclude<TicketSnapshotMode, 'dry-run'>, source: PublicTicketRefreshSource,
  previous: StoredPublicTicketArchive | null, now = new Date()): Promise<PublicTicketSnapshotPlan> {
  if (mode === 'incremental' && !previous) return {outcome:'no-bootstrap',fetched:0,skipped:0};
  const revision = await source.revision();
  if (mode === 'incremental' && previous && revision.version < previous.sourceVersion)
    throw new Error('Public projection revision regressed.');
  const today = ticketSnapshotDay(now);
  const changedMonths = mode === 'full' ? [] : [...new Set([...Object.keys(revision.months), ...Object.keys(previous!.sourceMonths)])]
    .filter(key => revision.months[key] !== previous!.sourceMonths[key]);
  let raw: unknown[] = [];
  if (mode === 'full') {
    raw = await source.documents(PUBLIC_TICKET_FULL_LIMIT + 1);
    if (raw.length > PUBLIC_TICKET_FULL_LIMIT) return {outcome:'budget-reached', fetched:raw.length, skipped:0};
  } else {
    // One checked transaction version, then only changed months. Query caps
    // include a sentinel so an incomplete page cannot replace an entire month.
    if (changedMonths.length > 6) return {outcome:'budget-reached', fetched:0, skipped:0};
    for (const month of changedMonths) {
      if (revision.months[month] === undefined) continue;
      const rows = await source.documents(PUBLIC_TICKET_INCREMENTAL_LIMIT + 1 - raw.length, month);
      raw.push(...rows);
      if (raw.length > PUBLIC_TICKET_INCREMENTAL_LIMIT) return {outcome:'budget-reached', fetched:raw.length, skipped:0};
    }
    if (changedMonths.length === 0 && previous!.sourceVersion !== revision.version)
      throw new Error('Public projection revision changed without a month change.');
  }
  // A concurrently edited projection is not a complete point-in-time read.
  if (mode === 'full' || changedMonths.length) {
    if (!sameRevision(revision, await source.revision())) throw new Error('Public projection changed during refresh.');
  }
  const touched = sanitizePublicTicketArchive(raw, today);
  const preserved = mode === 'incremental' ? previous!.tips.filter(tip => !changedMonths.includes(tip.date.slice(0, 7))) : [];
  const tips = [...preserved, ...touched];
  const byId = new Map(tips.map(tip => [tip.id, tip]));
  if (!tips.length || tips.length > PUBLIC_TICKET_FULL_LIMIT || tips.length !== byId.size)
    throw new Error('Empty, duplicate or oversized public projection.');
  const actualCounts = new Map<string,number>();
  for (const tip of tips) {
    const month = tip.date.slice(0,7);
    actualCounts.set(month,(actualCounts.get(month)||0)+1);
  }
  if ([...new Set([...actualCounts.keys(),...Object.keys(revision.counts)])].some(month =>
    (actualCounts.get(month) ?? 0) !== (revision.counts[month] ?? 0)))
    throw new Error('Public projection is incomplete against its revision ledger.');
  if (mode === 'incremental' && previous && !changedMonths.length
    && now.getTime() - Date.parse(previous.generatedAt) < 90 * 60_000
    && ticketSnapshotDay(new Date(previous.generatedAt)) === today)
    return {outcome:'unchanged',fetched:0,count:previous.count,
      generatedAt:previous.generatedAt,latestTicketDate:previous.latestTicketDate};
  tips.sort((a,b) => entryOrderKey(statsEntry(b)!).localeCompare(entryOrderKey(statsEntry(a)!)));
  const previousById = new Map(previous?.tips.map(tip => [tip.id, tip]));
  let created = 0, updated = 0, unchanged = 0;
  for (const tip of tips) {
    const old = previousById.get(tip.id);
    if (!old) created++;
    else if (JSON.stringify(old) !== JSON.stringify(tip)) updated++;
    else unchanged++;
  }
  const removed = (previous?.count ?? 0) - updated - unchanged;
  const archive: StoredPublicTicketArchive = {
    schemaVersion: PUBLIC_TICKET_SNAPSHOT_SCHEMA, generatedAt: now.toISOString(), latestTicketDate: tips[0].date,
    count: tips.length, tips, sourceVersion: revision.version, sourceMonths: revision.months,
    lastFullAt: mode === 'full' ? now.toISOString() : previous!.lastFullAt,
  };
  return {outcome:'ready', archive, summary:summarizePublicTickets(archive,today), fetched:raw.length,
    created,updated,unchanged,removed,skipped:raw.length - touched.length};
}
