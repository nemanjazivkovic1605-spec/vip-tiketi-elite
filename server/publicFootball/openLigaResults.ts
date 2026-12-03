import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { PublicMatch } from '../../src/types/publicFootball.js';
import { localDate } from '../sportsApi.js';

export const OPEN_LIGA_TERMS = 'https://www.openligadb.de/en/terms-of-use';
export const OPEN_LIGA_LICENSE = 'https://opendatacommons.org/licenses/odbl/1-0/';
export const OPEN_LIGA_ATTRIBUTION = 'Data from OpenLigaDB (www.openligadb.de), licensed under ODbL 1.0';
export const openLigaLeagues = {
  bl1: { name: 'Bundesliga', slug: 'germany-bundesliga' },
  bl2: { name: '2. Bundesliga', slug: 'germany-2-bundesliga' },
  bl3: { name: '3. Liga', slug: 'germany-3-liga' },
} as const;
export type OpenLigaCode = keyof typeof openLigaLeagues;
export const openLigaResultsFiles: Record<OpenLigaCode, string> = {
  bl1: 'data/openligadb/bl1.json', bl2: 'data/openligadb/bl2.json', bl3: 'data/openligadb/bl3.json',
};
type Scores = [number, number];
export type OpenLigaFixture = { id: number; group: number; kickoffAt: string; home: string; away: string; finished: boolean; ht: Scores | null; ft: Scores | null };
export type OpenLigaSeason = {
  source: 'OpenLigaDB';
  license: 'ODbL-1.0';
  league: OpenLigaCode;
  season: number;
  checkedAt: string;
  versions: Record<string, string>;
  fixtures: OpenLigaFixture[];
};

function utc(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return null;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString().slice(0, 19) === value.slice(0, 19) ? time.toISOString() : null;
}

const score = (value: unknown): value is Scores => Array.isArray(value) && value.length === 2
  && value.every(item => Number.isInteger(item) && item >= 0 && item <= 30);
const validTeam = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
  && value.length <= 100 && /^[\p{L}\p{N} .'’&()+/-]+$/u.test(value);
const validId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const groupNumber = (value: unknown): value is number => validId(value) && value <= 50;

export const openLigaSeason = (now = new Date()) => {
  const date = localDate(now);
  return Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < 7 ? 1 : 0);
};

function uniqueScore(results: unknown, resultType: number): Scores | null {
  if (!Array.isArray(results)) return null;
  const matching = results.filter(row => row && row.resultTypeID === resultType);
  if (!matching.length || matching.some(row => !score([row.pointsTeam1, row.pointsTeam2]))) return null;
  const [home, away] = [matching[0].pointsTeam1, matching[0].pointsTeam2];
  return matching.every(row => row.pointsTeam1 === home && row.pointsTeam2 === away) ? [home, away] : null;
}

export function normalizeOpenLigaFixtures(payload: unknown, league: OpenLigaCode, season: number, now = new Date()): OpenLigaFixture[] {
  if (!Array.isArray(payload) || payload.length > 450) throw new Error('Neispravan odgovor izvora.');
  const byId = new Map<number, OpenLigaFixture | null>();
  for (const row of payload) {
    const kickoffAt = utc(row?.matchDateTimeUTC);
    if (!row || row.leagueShortcut !== league || String(row.leagueSeason) !== String(season) ||
      !validId(row.matchID) || !groupNumber(row.group?.groupOrderID) || typeof row.matchIsFinished !== 'boolean' ||
      !kickoffAt || !validTeam(row.team1?.teamName) || !validTeam(row.team2?.teamName)) continue;
    const local = localDate(new Date(kickoffAt));
    if (local < `${season}-07-01` || local >= `${season + 1}-07-01`) continue;
    const home = row.team1.teamName.trim(), away = row.team2.teamName.trim();
    if (home.toLowerCase() === away.toLowerCase()) continue;
    const finished = row.matchIsFinished && Date.parse(kickoffAt) < now.getTime();
    if (row.matchIsFinished && !finished) continue;
    // OpenLigaDB /getresulttypes defines 1 = HalfTime and 2 = After90Minutes.
    const ft = finished ? uniqueScore(row.matchResults, 2) : null;
    const ht = ft ? uniqueScore(row.matchResults, 1) : null;
    const clean = { id: row.matchID as number, group: row.group.groupOrderID as number, kickoffAt,
      home, away, finished, ft, ht: ht && ft && ht[0] <= ft[0] && ht[1] <= ft[1] ? ht : null };
    if (!byId.has(clean.id)) byId.set(clean.id, clean);
    else if (JSON.stringify(byId.get(clean.id)) !== JSON.stringify(clean)) byId.set(clean.id, null);
  }
  return [...byId.values()].flatMap(row => row ? [row] : []).sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt) || a.id - b.id);
}

function validFixture(value: unknown): value is OpenLigaFixture {
  if (!value || typeof value !== 'object') return false;
  const row = value as OpenLigaFixture;
  return validId(row.id) && groupNumber(row.group) && typeof row.kickoffAt === 'string' && utc(row.kickoffAt) === row.kickoffAt
    && validTeam(row.home) && validTeam(row.away) && row.home.toLowerCase() !== row.away.toLowerCase()
    && typeof row.finished === 'boolean' && (row.ft === null || row.finished && score(row.ft))
    && (row.ht === null || !!row.ft && score(row.ht) && row.ht[0] <= row.ft[0] && row.ht[1] <= row.ft[1]);
}

export function parseOpenLigaSeason(league: OpenLigaCode, input: unknown): OpenLigaSeason | null {
    if (!input || typeof input !== 'object') return null;
    const value = input as OpenLigaSeason;
    if (value.source !== 'OpenLigaDB' || value.license !== 'ODbL-1.0' || value.league !== league
      || !Number.isInteger(value.season) || value.season < 2000 || value.season > 2100
      || typeof value.checkedAt !== 'string' || utc(value.checkedAt) !== value.checkedAt
      || !value.versions || typeof value.versions !== 'object' || Array.isArray(value.versions)
      || !Array.isArray(value.fixtures) || !value.fixtures.length || value.fixtures.length > 450 || !value.fixtures.every(validFixture)
      || new Set(value.fixtures.map(item => item.id)).size !== value.fixtures.length) return null;
    return value;
}

export function readOpenLigaSeason(league: OpenLigaCode, base = process.cwd()): OpenLigaSeason | null {
  try {
    return parseOpenLigaSeason(league, JSON.parse(readFileSync(resolve(base, openLigaResultsFiles[league]), 'utf8')));
  } catch { return null; }
}

const toScore = (pair: Scores | null) => ({ home: pair?.[0] ?? null, away: pair?.[1] ?? null });
const matchTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit' });

export function projectOpenLigaSeason(value: OpenLigaSeason, now = new Date()): PublicMatch[] {
  const age = now.getTime() - Date.parse(value.checkedAt);
  if (!Number.isFinite(age) || age < -5 * 60_000) return [];
  return value.fixtures.flatMap(row => {
    const kickoff = new Date(row.kickoffAt);
    const future = kickoff.getTime() > now.getTime();
    if (row.finished ? future || !row.ft : !future || age > 10 * 86_400_000) return [];
    return [{
      id: createHash('sha256').update(`openligadb:${value.league}:${row.id}`).digest('hex').slice(0, 32),
      league: { ...openLigaLeagues[value.league], country: 'Germany' },
      season: `${value.season}/${String(value.season + 1).slice(-2)}`, date: localDate(kickoff), time: matchTime.format(kickoff),
      kickoffAt: row.kickoffAt, homeTeam: row.home, awayTeam: row.away,
      status: row.finished ? 'finished' : 'scheduled', ht: toScore(row.ht), ft: toScore(row.ft),
      checkedAt: value.checkedAt, sources: ['openligadb'],
    }];
  });
}

export function readOpenLigaResults(now = new Date(), base = process.cwd()): PublicMatch[] {
  return (Object.keys(openLigaLeagues) as OpenLigaCode[]).flatMap(league => {
    const value = readOpenLigaSeason(league, base);
    return value ? projectOpenLigaSeason(value, now) : [];
  });
}
