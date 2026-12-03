import { MatchStatus, type MatchResult } from '../types.js';
import { formatLeagueName } from './leagueMapper.js';

export type PublicDayMatch = MatchResult & { pitchMatchId?: string };

const textKey = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const teamKey = (text: string) => textKey(text.replace(/\b(?:fc|cf|afc|sc)\b/gi, ''));
const leagueKey = (text: string) => {
  const value = textKey(formatLeagueName(text));
  // Only explicit aliases, not loosely similar leagues with shared names.
  return ({ eflchampionship: 'championship', englishchampionship: 'championship',
    primeradivision: 'laliga', spanishlaliga: 'laliga',
    bundesliga1: 'bundesliga', '1bundesliga': 'bundesliga', germanbundesliga: 'bundesliga',
    bundesliga2: '2bundesliga', german2bundesliga: '2bundesliga', germanbundesliga2: '2bundesliga',
    german3liga: '3liga', germany3liga: '3liga',
    brazilianseriea: 'campeonatobrasileiroseriea', italianseriea: 'seriea' } as Record<string, string>)[value] || value;
};
const minutes = (value: string) => /^\d{2}:\d{2}$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : NaN;
const fixtureFamily = (row: PublicDayMatch) =>
  `${row.date}:${leagueKey(row.league)}:${teamKey(row.homeTeam)}:${teamKey(row.awayTeam)}`;
export function sameDayFixture(a: PublicDayMatch, b: PublicDayMatch) {
  return a.id === b.id || fixtureFamily(a) === fixtureFamily(b) && Math.abs(minutes(a.time) - minutes(b.time)) <= 20;
}

const statusRank = (row: PublicDayMatch) => row.status === MatchStatus.FINISHED ? (row.score ? 5 : 4)
  : row.status === MatchStatus.POSTPONED ? 3 : row.status === MatchStatus.LIVE ? 2 : 1;

// Keep a verified score in preference to a stale scheduled row; never invent a
// tie-breaker for two disagreeing reported full-time results.
export function mergePublicDayMatches(input: readonly PublicDayMatch[], date: string) {
  type Merged = { row: PublicDayMatch; scoreConflict?: boolean };
  const matches: Merged[] = [];
  const families = new Map<string, Merged[]>();
  const identifiers = new Map<string, Merged>();
  for (const row of input) {
    if (row.date !== date) continue;
    const family = fixtureFamily(row);
    const candidates = families.get(family) || [];
    const duplicate = identifiers.get(row.id) || candidates.find(item => sameDayFixture(item.row, row));
    if (!duplicate) {
      const entry = { row };
      matches.push(entry);
      candidates.push(entry);
      families.set(family, candidates);
      identifiers.set(row.id, entry);
      continue;
    }
    identifiers.set(row.id, duplicate);
    const existing = duplicate.row;
    if (existing.status === MatchStatus.FINISHED && row.status === MatchStatus.FINISHED
      && existing.score && row.score && (existing.score.home !== row.score.home || existing.score.away !== row.score.away)) {
      duplicate.scoreConflict = true;
    }
    const preferred = statusRank(row) > statusRank(existing) ? row : existing;
    // Keep the optional on-demand xG link only when we matched the same fixture.
    const pitchMatchId = preferred.pitchMatchId || existing.pitchMatchId || row.pitchMatchId;
    // Keep the first published identity instead of changing the DOM key simply
    // because another matched source provided the later result.
    duplicate.row = { ...preferred, id: existing.id, ...(pitchMatchId ? { pitchMatchId } : {}) };
  }
  return matches.map(({ row, scoreConflict }) => scoreConflict ? { ...row, score: undefined } : row)
    .sort((a, b) => a.time.localeCompare(b.time) || a.league.localeCompare(b.league) || a.id.localeCompare(b.id));
}
