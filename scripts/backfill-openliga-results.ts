import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  normalizeOpenLigaFixtures, openLigaLeagues, parseOpenLigaSeason, type OpenLigaCode, type OpenLigaSeason,
} from '../server/publicFootball/openLigaResults.js';

const userAgent = 'EliteVIPTips/1.0 (+https://eliteviptips.com; support@eliteviptips.com)';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export const archiveFile = 'data/openligadb/history.json.gz';
export const backfillYears = [2023, 2024, 2025] as const;
const codes = Object.keys(openLigaLeagues) as OpenLigaCode[];
const lastRound: Record<OpenLigaCode, number> = { bl1: 34, bl2: 34, bl3: 38 };
type Archive = { source: 'OpenLigaDB'; license: 'ODbL-1.0'; seasons: OpenLigaSeason[] };
const maxPayload = 3_000_000;
let earliestRequest = 0;

async function request(path: string): Promise<unknown> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(Math.max(0, earliestRequest - Date.now()));
    earliestRequest = Date.now() + 1750 + Math.random() * 500;
    let response: Response;
    try {
      response = await fetch(new URL(path, 'https://api.openligadb.de/'), {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(12_000),
      });
    } catch (error) {
      if (attempt === 2) throw error;
      await sleep(3000 * 2 ** attempt + Math.random() * 1000);
      continue;
    }
    if (response.ok) {
      if (Number(response.headers.get('content-length')) > maxPayload) throw new Error('Odgovor je prevelik.');
      const body = await response.text();
      if (Buffer.byteLength(body) > maxPayload) throw new Error('Odgovor je prevelik.');
      return JSON.parse(body);
    }
    await response.body?.cancel();
    if (response.status !== 429 && response.status < 500 || attempt === 2) throw new Error(`HTTP ${response.status}`);
    const raw = response.headers.get('Retry-After');
    const retryAfter = raw === null ? 0 : /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
    if (retryAfter > 30_000) throw new Error('Upstream traži dužu pauzu.');
    await sleep(Math.max(3000 * 2 ** attempt, Number.isFinite(retryAfter) ? retryAfter : 0) + Math.random() * 500);
  }
  throw new Error('Izvor nije dostupan.');
}

export async function getHistoricalRound(league: OpenLigaCode, season: typeof backfillYears[number], now: Date,
  source: (path: string) => Promise<unknown> = request) {
  const round = lastRound[league];
  const version = await source(`/getlastchangedate/${league}/${season}/${round}`);
  if (typeof version !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)?$/.test(version)) {
    throw new Error('Izvor nije potvrdio verziju završnog kola.');
  }
  const data = await source(`/getmatchdata/${league}/${season}`);
  const fixtures = normalizeOpenLigaFixtures(data, league, season, now).filter(row => row.finished && row.ft !== null);
  const expected = league === 'bl3' ? 380 : 306;
  if (!Array.isArray(data) || fixtures.length < expected * 0.85 || fixtures.length > expected) {
    throw new Error('Ne postoji dovoljno potvrđenih rezultata za istorijsku sezonu.');
  }
  const value = { source: 'OpenLigaDB', license: 'ODbL-1.0', league, season, checkedAt: now.toISOString(),
    versions: { [round]: version }, fixtures } satisfies OpenLigaSeason;
  return { value, raw: data.length, excluded: data.length - fixtures.length, missingHt: fixtures.filter(row => !row.ht).length };
}

function readArchive(path: string): Archive {
  try {
    const raw = readFileSync(path);
    if (raw.length > maxPayload) throw new Error('Prevelika kompresovana baza.');
    const value = JSON.parse(gunzipSync(raw, { maxOutputLength: maxPayload }).toString('utf8')) as Archive;
    if (value.source !== 'OpenLigaDB' || value.license !== 'ODbL-1.0' || !Array.isArray(value.seasons)
      || value.seasons.length > codes.length * backfillYears.length) throw new Error('Neispravan format.');
    const seen = new Set<string>();
    for (const row of value.seasons) {
      const id = `${row.league}/${row.season}`;
      if (!codes.includes(row.league) || !backfillYears.some(year => year === row.season) || !parseOpenLigaSeason(row.league, row)
        || row.fixtures.some(fixture => !fixture.finished || !fixture.ft) || seen.has(id)) throw new Error('Neispravna sezona.');
      seen.add(id);
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { source: 'OpenLigaDB', license: 'ODbL-1.0', seasons: [] };
  }
}

async function runBackfill() {
  const path = resolve(process.cwd(), archiveFile);
  const archive = readArchive(path);
  let added = 0;
  for (const league of codes) for (const season of backfillYears) {
    // Completed seasons are immutable in the provider's Swagger guidance. Do not repoll our validated durable cache.
    if (archive.seasons.some(row => row.league === league && row.season === season)) continue;
    try {
      const { value, raw, excluded, missingHt } = await getHistoricalRound(league, season, new Date());
      archive.seasons.push(value);
      added++;
      console.log(`${league} ${season}: ${value.fixtures.length} FT; ${value.fixtures.length - missingHt} HT; ${raw} preuzetih, ${excluded} izostavljenih, ${missingHt} bez HT.`);
    } catch (error) {
      console.error(`${league} ${season}: ${error instanceof Error ? error.message : 'preuzimanje nije uspelo'}`);
      process.exitCode = 1;
    }
  }
  if (added) {
    archive.seasons.sort((a, b) => a.league.localeCompare(b.league) || a.season - b.season);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path + '.tmp', gzipSync(JSON.stringify(archive), { level: 9 }));
    renameSync(path + '.tmp', path);
  }
  console.log(`Arhiva: ${archive.seasons.length} liga-sezona, ${added} novo preuzetih.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await runBackfill();
