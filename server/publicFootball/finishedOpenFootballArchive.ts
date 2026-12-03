import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { PublicMatch } from '../../src/types/publicFootball.js';
import { localDate, validDate } from '../sportsApi.js';
import { historicalLeagueSpecs } from './historicalLeagueSpecs.js';

export const finishedOpenFootballPath = 'data/match-history/international-history.json.gz';
export const officialOpenFootballRepository = 'https://github.com/openfootball/football.json';
export type HistoricalLeagueFile = keyof typeof historicalLeagueSpecs;
type Score = [number, number];
export type HistoricalRow = [date: string, home: string, away: string, ft: Score, ht: Score | null];
export type HistoricalSourceFile = { league: HistoricalLeagueFile; season: string; matches: HistoricalRow[] };
export type FinishedOpenFootballArchive = {
  source: 'OpenFootball'; license: 'CC0-1.0'; revision: string; capturedAt: string; datasets: HistoricalSourceFile[];
};

const asObj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const team = (value: unknown) => typeof value === 'string' && value.length <= 100
  && /^[\p{L}\p{M}\p{N} .’'&()+/:–-]+$/u.test(value) ? value.trim() : '';
const score = (value: unknown): Score | null => Array.isArray(value) && value.length === 2
  && value.every(x => Number.isInteger(x) && x >= 0 && x <= 30) ? value as Score : null;
const seasonEnd = (season: string) => Number(season.slice(0, 4)) + 1;
const validSeason = (season: string) => /^20\d{2}-\d{2}$/.test(season) && season.slice(5) === String(seasonEnd(season)).slice(-2);
const homeAndAway = (input: string) => input.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function historicalRow(season: string, date: unknown, home: unknown, away: unknown, full: unknown, half: unknown): HistoricalRow | null {
  if (!validSeason(season) || typeof date !== 'string' || !validDate(date)
      || date < `${season.slice(0, 4)}-07-01` || date >= `${seasonEnd(season)}-07-01`) return null;
  const h = team(home), a = team(away), ft = score(full), ht = score(half);
  if (!h || !a || homeAndAway(h) === homeAndAway(a) || !ft) return null;
  return [date, h, a, ft, ht && ht[0] <= ft[0] && ht[1] <= ft[1] ? ht : null];
}

// The official JSON uses both score: [home, away] and named score.ft / score.ht.
// Never interpret a field for extra time or penalties as a league result at 90 minutes.
export function normalizeFinishedOpenFootball(input: unknown, season: string): HistoricalRow[] {
  const rows = asObj(input).matches;
  if (!Array.isArray(rows) || rows.length > 800) return [];
  const valid = new Map<string, HistoricalRow | null>();
  for (const value of rows) {
    const row = asObj(value), scores = asObj(row.score);
    if (scores.et != null || scores.p != null) continue;
    const ft = Array.isArray(row.score) ? row.score : scores.ft;
    const match = historicalRow(season, row.date, row.team1, row.team2, ft, scores.ht);
    if (!match) continue;
    const key = `${match[0]}:${homeAndAway(match[1])}:${homeAndAway(match[2])}`;
    if (!valid.has(key)) valid.set(key, match);
    else if (JSON.stringify(valid.get(key)) !== JSON.stringify(match)) valid.set(key, null);
  }
  return [...valid.values()].flatMap(row => row ? [row] : []).sort((a, b) =>
    a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || a[2].localeCompare(b[2]));
}

let cached: FinishedOpenFootballArchive | null | undefined;
export function readFinishedOpenFootballFile(): FinishedOpenFootballArchive | null {
  if (cached !== undefined) return cached;
  try {
    const raw = asObj(JSON.parse(gunzipSync(readFileSync(resolve(process.cwd(), finishedOpenFootballPath)), { maxOutputLength: 2_500_000 }).toString()));
    if (raw.source !== 'OpenFootball' || raw.license !== 'CC0-1.0' || typeof raw.capturedAt !== 'string'
      || !Number.isFinite(Date.parse(raw.capturedAt)) || typeof raw.revision !== 'string' || !/^[a-f0-9]{40}$/.test(raw.revision)
      || !Array.isArray(raw.datasets) || raw.datasets.length > 60) return cached = null;
    const datasets: HistoricalSourceFile[] = [];
    const seen = new Set<string>();
    for (const item of raw.datasets) {
      const row = asObj(item), league = row.league as HistoricalLeagueFile;
      if (!Object.hasOwn(historicalLeagueSpecs, league) || typeof row.season !== 'string' || !validSeason(row.season)
        || !Array.isArray(row.matches) || !row.matches.length || row.matches.length > 800 || seen.has(`${league}:${row.season}`)) return cached = null;
      const matches = row.matches.flatMap(x => {
        if (!Array.isArray(x) || x.length !== 5) return [];
        const parsed = historicalRow(row.season as string, x[0], x[1], x[2], x[3], x[4]);
        return parsed ? [parsed] : [];
      });
      if (matches.length !== row.matches.length) return cached = null;
      seen.add(`${league}:${row.season}`);
      datasets.push({ league, season: row.season, matches });
    }
    return cached = { source: 'OpenFootball', license: 'CC0-1.0', revision: raw.revision, capturedAt: raw.capturedAt, datasets };
  } catch { return cached = null; }
}

const pair = (score: Score | null) => ({ home: score?.[0] ?? null, away: score?.[1] ?? null });
export function projectFinishedOpenFootball(archive: FinishedOpenFootballArchive | null, now: Date): PublicMatch[] {
  if (!archive || Date.parse(archive.capturedAt) > now.getTime()) return [];
  const today = localDate(now);
  return archive.datasets.flatMap(({ league, season, matches }) => {
    const { slug, name, country } = historicalLeagueSpecs[league];
    return seasonEnd(season) > Number(today.slice(0, 4)) ? [] : matches.flatMap(([date, home, away, ft, ht]) => date >= today ? [] : [{
      id: createHash('sha256').update(JSON.stringify(['openfootball-historical', slug, date, homeAndAway(home), homeAndAway(away)])).digest('hex').slice(0, 32),
      league: { slug, name, country }, season: season.replace('-', '/'), date, time: null, kickoffAt: null,
      homeTeam: home, awayTeam: away, status: 'finished' as const, ft: pair(ft), ht: pair(ht),
      checkedAt: null, sources: ['openfootball' as const],
    }]);
  });
}
