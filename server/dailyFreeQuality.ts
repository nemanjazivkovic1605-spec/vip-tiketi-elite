import type { Candidate } from './dailyPickSelection.js';
import type { EnrichedMatchStats } from '../src/services/sportsData/sportsDataProvider.js';
import { teamKey } from './freeFootballFeeds.js';
import { isFreshOddsTimestamp } from './oddsPolicy.js';

export type DailyDataStatus = 'available' | 'missing' | 'insufficient' | 'stale' | 'unknown';
export type DailyFreeQualityAssessment = {
  eligible: boolean;
  qualityScore: number;
  rejectionReasons: string[];
  sample: { homeLast5: number; awayLast5: number };
  dataStatus: Record<string, DailyDataStatus>;
  missingData: string[];
  statsRetrievedAt: string;
};

type RecordValue = Record<string, any>;
const object = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const first = (...values: unknown[]) => values.find(value => value !== undefined && value !== null && value !== '');
const number = (value: unknown) => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
};
const parsedDate = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const hasData = (value: unknown) => {
  if (Array.isArray(value)) return value.some(hasData);
  if (value && typeof value === 'object') return Object.values(value as RecordValue).some(hasData);
  return value !== undefined && value !== null && value !== '';
};

export function completedRecentMatches(value: unknown, kickoffAt: string, now = new Date()) {
  const kickoff = Date.parse(kickoffAt);
  const cutoffDays = Number(process.env.DAILY_FREE_MAX_LAST_MATCH_AGE_DAYS || 120);
  const maxAgeMs = Number.isFinite(cutoffDays) && cutoffDays >= 1 && cutoffDays <= 365 ? cutoffDays * 86_400_000 : 120 * 86_400_000;
  const rows = Array.isArray(value) ? value : [];
  return rows.filter((raw) => {
    const row = object(raw);
    const fixture = object(row.fixture);
    const teams = object(row.teams);
    const goals = object(row.goals);
    const score = object(row.score);
    const fulltime = object(first(score.fulltime, score.fullTime));
    const date = parsedDate(first(fixture.date, row.date, row.dateEvent, row.strTimestamp));
    const status = String(first(object(fixture.status).short, row.strStatus, row.status, row.matchStatus) || '').toLowerCase();
    const final = /^(ft|aet|pen|finished|match finished|full.?time)$/.test(status) || row.matchIsFinished === true;
    const homeScore = number(first(goals.home, fulltime.home, row.homeScore, row.intHomeScore));
    const awayScore = number(first(goals.away, fulltime.away, row.awayScore, row.intAwayScore));
    const teamsKnown = Boolean(first(object(teams.home).name, row.homeTeam, row.strHomeTeam)
      && first(object(teams.away).name, row.awayTeam, row.strAwayTeam));
    return date !== null && date < kickoff && date <= now.getTime() && kickoff - date <= maxAgeMs
      && final && homeScore !== null && awayScore !== null && teamsKnown;
  });
}

const dateOnly = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 10) : null;

export function assessDailyFreeCandidate(candidate: Candidate, stats: EnrichedMatchStats | null, now = new Date()): DailyFreeQualityAssessment {
  const rejectionReasons: string[] = [];
  const kickoff = Date.parse(candidate.kickoffAt || '');
  if (!Number.isFinite(kickoff) || kickoff <= now.getTime() + 30 * 60_000) rejectionReasons.push('Termin utakmice nedostaje, nije validan ili je preblizu/pocetak je vec prosao.');
  if (candidate.status !== 'ACTIVE') rejectionReasons.push('Utakmica nije aktivna za predlog.');
  if (!candidate.homeTeam?.trim() || !candidate.awayTeam?.trim() || !candidate.league?.trim()) rejectionReasons.push('Nedostaju timovi ili takmicenje.');
  if (!Number.isFinite(candidate.odds) || candidate.odds <= 1 || !candidate.oddsProvider) rejectionReasons.push('Nema potvrdene stvarne kvote i izvora kvote.');
  if (!candidate.oddsUpdatedAt || !isFreshOddsTimestamp(candidate.oddsUpdatedAt, now)) rejectionReasons.push('Kvota nema svezu vremensku oznaku.');
  if (candidate.analysisSource === 'market-odds') rejectionReasons.push('Kandidat nema statisticki model, vec samo trzisnu kvotu.');

  const lastMatches = object(stats?.lastMatches);
  const homeRows = Array.isArray(lastMatches.home) ? lastMatches.home : [];
  const awayRows = Array.isArray(lastMatches.away) ? lastMatches.away : [];
  const homeCount = Number.isFinite(kickoff) ? completedRecentMatches(homeRows, candidate.kickoffAt!, now).length : 0;
  const awayCount = Number.isFinite(kickoff) ? completedRecentMatches(awayRows, candidate.kickoffAt!, now).length : 0;
  const statsHome = stats?.homeTeam;
  const statsAway = stats?.awayTeam;
  const statsDate = dateOnly(stats?.date);
  if (statsHome && teamKey(statsHome) !== teamKey(candidate.homeTeam)) rejectionReasons.push('Izvorna statistika ne odgovara domacinu kandidata.');
  if (statsAway && teamKey(statsAway) !== teamKey(candidate.awayTeam)) rejectionReasons.push('Izvorna statistika ne odgovara gostu kandidata.');
  if (statsDate && dateOnly(candidate.kickoffAt) && statsDate !== dateOnly(candidate.kickoffAt)) rejectionReasons.push('Datum statistickog izvora ne odgovara utakmici.');
  if (homeCount < 5) rejectionReasons.push('Nema najmanje pet potvrdenih skorijih utakmica domacina.');
  if (awayCount < 5) rejectionReasons.push('Nema najmanje pet potvrdenih skorijih utakmica gosta.');

  const dataStatus: Record<string, DailyDataStatus> = {
    fixture: Number.isFinite(kickoff) && candidate.homeTeam && candidate.awayTeam && candidate.league ? 'available' : 'missing',
    actualOdds: candidate.odds > 1 && Boolean(candidate.oddsProvider) ? 'available' : 'missing',
    oddsTimestamp: candidate.oddsUpdatedAt ? isFreshOddsTimestamp(candidate.oddsUpdatedAt, now) ? 'available' : 'stale' : 'missing',
    homeLast5: homeCount >= 5 ? 'available' : homeCount ? 'insufficient' : 'missing',
    awayLast5: awayCount >= 5 ? 'available' : awayCount ? 'insufficient' : 'missing',
    last10: homeCount >= 10 && awayCount >= 10 ? 'available' : 'insufficient',
    standings: hasData(stats?.standings) ? 'available' : 'missing',
    h2h: hasData(stats?.h2h) ? 'available' : 'missing',
    goalsForAgainst: hasData(stats?.goalsForAgainst) ? 'available' : 'missing',
    homeAwayForm: hasData(stats?.homeAwayForm) ? 'available' : 'missing',
    halftime: hasData(stats?.statistics) ? 'available' : 'missing',
    xg: hasData(stats?.xg) ? 'available' : 'missing',
    xga: hasData(stats?.xg) ? 'unknown' : 'missing',
    injuries: hasData(stats?.injuries) ? 'available' : 'missing',
    sourceUpdatedAt: 'unknown',
  };
  const required = ['fixture', 'actualOdds', 'oddsTimestamp', 'homeLast5', 'awayLast5'];
  const availableCount = Object.values(dataStatus).filter(status => status === 'available').length;
  const qualityScore = Math.round(availableCount / Object.keys(dataStatus).length * 100);
  const missingData = Object.entries(dataStatus).filter(([, status]) => status !== 'available').map(([field, status]) => `${field}: ${status}`);
  return {
    eligible: required.every(field => dataStatus[field] === 'available') && rejectionReasons.length === 0,
    qualityScore,
    rejectionReasons,
    sample: { homeLast5: homeCount, awayLast5: awayCount },
    dataStatus,
    missingData,
    statsRetrievedAt: now.toISOString(),
  };
}
