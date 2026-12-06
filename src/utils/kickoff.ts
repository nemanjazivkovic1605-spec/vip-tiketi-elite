import type { DailyAnalysisItem, Match } from '../types.js';
import { getKickoffTime } from './dailyPublication.js';

const BELGRADE = { timeZone: 'Europe/Belgrade' };
const belgradeDay = new Intl.DateTimeFormat('en-CA', BELGRADE);
const belgradeClock = new Intl.DateTimeFormat('en-GB', { ...BELGRADE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const belgradeOffset = new Intl.DateTimeFormat('en', { ...BELGRADE, timeZoneName: 'shortOffset' });

export const parseKickoffInstant = (kickoffAt?: string) =>
  typeof kickoffAt === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(kickoffAt) ? Date.parse(kickoffAt) : NaN;

export function resolveBelgradeKickoff(day: string, time: string, kickoffAt?: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;

  const wallClock = Date.parse(`${day}T${time}:00Z`);
  if (!Number.isFinite(wallClock) || new Date(wallClock).toISOString().slice(0, 10) !== day) return NaN;

  const matchesSchedule = (value: number) => Number.isFinite(value)
    && belgradeDay.format(value) === day && belgradeClock.format(value) === time;
  const explicit = parseKickoffInstant(kickoffAt);
  if (matchesSchedule(explicit)) return explicit;

  const offsetHours = (value: number) => Number(belgradeOffset.formatToParts(value)
    .find(part => part.type === 'timeZoneName')?.value.match(/GMT([+-]\d+)/)?.[1]);
  // Try both offsets on transition days. An ambiguous time closes at its first occurrence.
  const candidates = [wallClock - 86_400_000, wallClock + 86_400_000]
    .map(value => wallClock - offsetHours(value) * 3_600_000)
    .filter(matchesSchedule);
  return candidates.length ? Math.min(...candidates) : NaN;
}

export function getMatchKickoff(match: Match, ticketDate: string) {
  if (match.eventTimeUnknown) return NaN;
  return resolveBelgradeKickoff(match.eventDate || ticketDate, match.eventTime || match.time, match.kickoffAt);
}

type DailySchedule = Pick<DailyAnalysisItem, 'date' | 'time' | 'matchTime' | 'kickoffTime' | 'kickoffAt'>;

export function getDailyAnalysisKickoff(item: DailySchedule) {
  const time = getKickoffTime(item);
  return time ? resolveBelgradeKickoff(item.date, time, item.kickoffAt) : parseKickoffInstant(item.kickoffAt);
}
