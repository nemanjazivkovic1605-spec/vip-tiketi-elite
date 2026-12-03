import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  normalizeOpenLigaFixtures, openLigaLeagues, openLigaResultsFiles, openLigaSeason, projectOpenLigaSeason, readOpenLigaSeason,
  type OpenLigaCode, type OpenLigaFixture, type OpenLigaSeason,
} from '../server/publicFootball/openLigaResults.js';
import { readOpenLigaHistory } from '../server/publicFootball/openLigaHistory.js';
import type { PublicMatch } from '../src/types/publicFootball.js';

const userAgent = 'EliteVIPTips/1.0 (+https://eliteviptips.com; support@eliteviptips.com)';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const root = process.cwd();
let earliestRequest = 0;
let httpAttempts = 0;
const maxPayload = 1_000_000;

async function request(path: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(Math.max(0, earliestRequest - Date.now()));
    earliestRequest = Date.now() + 1250 + Math.random() * 250;
    let response: Response;
    try {
      httpAttempts++;
      response = await fetch('https://api.openligadb.de/' + path, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (attempt === 2) throw error;
      await sleep(2000 * 2 ** attempt + Math.random() * 500);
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
    await sleep(Math.max(2000 * 2 ** attempt, Number.isFinite(retryAfter) ? retryAfter : 0) + Math.random() * 500);
  }
  throw new Error('Izvor nije dostupan.');
}

function version(value: unknown) {
  // The change endpoint reports wall time, not an event kickoff timestamp.
  // Treat the original timestamp as an opaque exact version; no timezone assumptions.
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)?$/.test(value)) {
    throw new Error('Izvor nije potvrdio verziju kola.');
  }
  return value;
}

const groupsToCheck = (previous: OpenLigaSeason, now: Date) => {
  const time = now.getTime();
  const newestPlayedGroup = previous.fixtures.filter(row => Date.parse(row.kickoffAt) <= time)
    .sort((a, b) => b.kickoffAt.localeCompare(a.kickoffAt))[0]?.group;
  const nextGroup = previous.fixtures
    .filter(row => !row.finished && Date.parse(row.kickoffAt) > time)
    .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt))[0]?.group;
  // Two groups per league, once each day. Distant season changes are fetched as that round approaches.
  return [...new Set([newestPlayedGroup, nextGroup].filter((group): group is number => !!group))];
};
const allowFreshBootstrap = (rows: OpenLigaFixture[], now: Date) => {
  const millis = now.getTime(), days14 = 14 * 86_400_000;
  return rows.length >= 100 && rows.some(row => row.finished && !!row.ft && Date.parse(row.kickoffAt) >= millis - days14)
    && rows.some(row => !row.finished && Date.parse(row.kickoffAt) > millis && Date.parse(row.kickoffAt) <= millis + days14);
};

type SourceCounts = { fetched: number; excluded: number };
function validatedFixtures(value: unknown, league: OpenLigaCode, season: number, now: Date,
  counts?: SourceCounts, group?: number) {
  if (counts && Array.isArray(value)) counts.fetched += value.length;
  const fixtures = normalizeOpenLigaFixtures(value, league, season, now).filter(row => group === undefined || row.group === group);
  if (counts && Array.isArray(value)) counts.excluded += Math.max(0, value.length - fixtures.length);
  return fixtures;
}

export async function refreshOpenLigaLeague(league: OpenLigaCode, now: Date, previous: OpenLigaSeason | null,
  requestFeed: (path: string) => Promise<unknown> = request, counts?: SourceCounts) {
  const season = openLigaSeason(now);
  if (!previous || previous.season !== season) {
    const groupData = await requestFeed(`getcurrentgroup/${league}`) as { groupOrderID?: number } | null;
    const group = groupData?.groupOrderID ?? 0;
    if (!Number.isInteger(group) || group < 1 || group > 50) throw new Error('Izvor nije potvrdio aktuelno kolo.');
    const upstreamVersion = version(await requestFeed(`getlastchangedate/${league}/${season}/${group}`));
    const fixtures = validatedFixtures(await requestFeed(`getmatchdata/${league}/${season}`), league, season, now, counts);
    if (!allowFreshBootstrap(fixtures, now)) throw new Error('Nema dovoljno svežih rezultata i predstojećih mečeva.');
    return { source: 'OpenLigaDB', license: 'ODbL-1.0', league, season, checkedAt: now.toISOString(),
      versions: { [group]: upstreamVersion }, fixtures } satisfies OpenLigaSeason;
  }

  let changed = false;
  const versions = { ...previous.versions };
  let fixtures = previous.fixtures;
  const groups = groupsToCheck(previous, now);
  for (const group of groups) {
    const upstreamVersion = version(await requestFeed(`getlastchangedate/${league}/${season}/${group}`));
    if (versions[group] === upstreamVersion) continue;
    const update = validatedFixtures(await requestFeed(`getmatchdata/${league}/${season}/${group}`), league, season, now, counts, group);
    const groupBefore = fixtures.filter(row => row.group === group);
    const byId = new Map(update.map(row => [row.id, row]));
    if (update.length < 6 || groupBefore.some(row => !byId.has(row.id) || row.ft && !byId.get(row.id)?.ft || row.ht && !byId.get(row.id)?.ht)) {
      throw new Error('Izvor je vratio nepotpuno kolo; prethodni podaci su sačuvani.');
    }
    const allOtherIds = new Set(fixtures.filter(row => row.group !== group).map(row => row.id));
    if (update.some(row => allOtherIds.has(row.id))) throw new Error('Kolo sadrži duplirane identifikatore.');
    fixtures = [...fixtures.filter(row => row.group !== group), ...update]
      .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt) || a.id - b.id);
    versions[group] = upstreamVersion;
    changed = true;
  }
  // Renew a successful unchanged check at most once a week, so a quiet break
  // will not make upcoming fixtures look unverified forever or trigger daily deploys.
  const renewCheck = groups.length > 0 && now.getTime() - Date.parse(previous.checkedAt) >= 7 * 86_400_000;
  return changed || renewCheck ? { ...previous, versions, fixtures, checkedAt: now.toISOString() } : null;
}

export function summarizeOpenLigaChanges(previous: OpenLigaSeason | null, current: OpenLigaSeason | null) {
  const before = new Map((previous?.fixtures || []).map(row => [row.id, row]));
  let created = 0, updated = 0, unchanged = 0, newResults = 0;
  for (const row of current?.fixtures || []) {
    const existing = before.get(row.id);
    if (!existing) created++;
    else if (JSON.stringify(existing) === JSON.stringify(row)) unchanged++;
    else updated++;
    if (row.finished && row.ft && !existing?.ft) newResults++;
  }
  return { created, updated, unchanged, newResults };
}

export function previousOpenLigaSeasonArchived(previous: OpenLigaSeason, archive: PublicMatch[], now: Date) {
  const archived = new Map(archive.map(row => [row.id, row]));
  return projectOpenLigaSeason(previous, now).filter(row => row.status === 'finished').every(row => {
    const match = archived.get(row.id);
    return match?.ft.home === row.ft.home && match.ft.away === row.ft.away
      && (row.ht.home == null || row.ht.away == null || match.ht.home === row.ht.home && match.ht.away === row.ht.away);
  });
}

async function runCollector() {
  const write = process.env.OPEN_LIGA_WRITE === 'true';
  const now = new Date();
  const summary: string[] = [];
  let failed = 0, changed = 0, retained = 0;
  const leagues = Object.keys(openLigaLeagues) as OpenLigaCode[];
  for (const league of leagues) {
    const counts: SourceCounts = { fetched: 0, excluded: 0 };
    const previous = readOpenLigaSeason(league, root);
    try {
      if (previous && previous.season !== openLigaSeason(now) && !previousOpenLigaSeasonArchived(previous, readOpenLigaHistory(now), now))
        throw new Error('Prethodna sezona nije kompletno sačuvana u arhivi; ostaje postojeća kopija.');
      const value = await refreshOpenLigaLeague(league, now, previous, request, counts);
      if (value && write) {
        const file = resolve(root, openLigaResultsFiles[league]);
        mkdirSync(dirname(file), { recursive: true });
        // Write the validated file atomically; publication is a separate workflow step.
        const temporary = file + '.tmp';
        const header = JSON.stringify({ ...value, fixtures: undefined });
        const fixtures = value.fixtures.map(row => '  ' + JSON.stringify(row)).join(',\n');
        writeFileSync(temporary, header.slice(0, -1) + ',"fixtures":[\n' + fixtures + '\n]}\n');
        renameSync(temporary, file);
        const saved = readOpenLigaSeason(league, root);
        if (JSON.stringify(saved) !== JSON.stringify(value)) throw new Error('Lokalna potvrda upisa nije uspela.');
      }
      if (value) changed++;
      else retained++;
      const current = value ?? previous;
      const ft = current?.fixtures.filter(row => row.finished && row.ft).length ?? 0;
      const ht = current?.fixtures.filter(row => row.finished && row.ht).length ?? 0;
      const { created, updated, unchanged, newResults } = summarizeOpenLigaChanges(previous, current);
      const state = !value ? 'provereno bez promene' : write ? 'spremno za objavu' : 'promena pronađena (bez upisa)';
      summary.push(`| ${openLigaLeagues[league].name} | ${state} | ${counts.fetched} | ${created} | ${updated} | ${unchanged} | ${counts.excluded} | ${newResults} | ${ft}/${ht} |`);
    } catch (error) {
      failed++;
      console.warn(`${league}: ažuriranje nije uspelo; važeća kopija nije objavljena ponovo.`);
      summary.push(`| ${openLigaLeagues[league].name} | greška, zadržana kopija | ${counts.fetched} | — | — | — | — | — | — |`);
      if (process.env.OPEN_LIGA_DEBUG === 'true' && error instanceof Error) console.warn(error.message);
    }
  }
  const report = [
    '### OpenLigaDB (ODbL 1.0)',
    '',
    `- Režim: ${write ? 'stvarno osvežavanje' : 'dry-run (bez upisa)'}`,
    `- HTTP pokušaji prema izvoru: ${httpAttempts}`,
    `- Lige s promenama: ${changed}; nepromenjene: ${retained}; neuspele: ${failed}`,
    '',
    '| Liga | Ishod provere | Preuzeto | Dodato | Ažurirano | Sačuvano bez izmene | Izostavljeno | Novih FT | Ukupno FT/HT |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...summary, '',
  ].join('\n');
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed_files=${changed}\nfailed_leagues=${failed}\n`);
  if (failed === leagues.length || failed > 0 && !process.env.GITHUB_OUTPUT) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await runCollector();
