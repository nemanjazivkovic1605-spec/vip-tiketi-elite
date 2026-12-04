import { TicketStatus, TipPublicationStatus, type Match, type Tip } from '../types.js';
import { formatLeagueName } from './leagueMapper.js';
import { hasRealTicketOdds, isFinishedForStats, sortTicketsByDate } from './tickets.js';
import { STATS_SCHEMA, type PublicStatsSummary } from './publicStats.js';

export const PUBLIC_TICKET_SNAPSHOT_SCHEMA = 1;
export const PUBLIC_TICKET_FULL_LIMIT = 3_000;
export const PUBLIC_TICKET_INCREMENTAL_LIMIT = 360;
export const PUBLIC_TICKET_STALE_MS = 3 * 60 * 60_000;
export const HOMEPAGE_RECENT_MAX_AGE_MS = 72 * 60 * 60_000;

export type PublicTicketFreshness = 'current' | 'saved';
type TicketSnapshotMeta = {
  schemaVersion: typeof PUBLIC_TICKET_SNAPSHOT_SCHEMA;
  generatedAt: string;
  latestTicketDate: string;
  count: number;
};
export type PublicTicketArchive = TicketSnapshotMeta & { tips: Tip[]; freshness: PublicTicketFreshness };
export type PublicTicketSummary = TicketSnapshotMeta & {
  stats: PublicStatsSummary;
  recentTips: Tip[];
  yesterdayWonOdds: number | null;
  day: string;
  freshness: PublicTicketFreshness;
};
export type StoredPublicTicketArchive = Omit<PublicTicketArchive, 'freshness'> & {
  sourceVersion: number;
  sourceMonths: Record<string, number>;
  lastFullAt: string;
};
export type StoredPublicTicketSummary = Omit<PublicTicketSummary, 'freshness'>;

const text = (value: unknown, max: number): string => typeof value === 'string' && value.length <= max ? value : '';
const optional = (value: unknown, max: number): string | undefined => text(value, max) || undefined;
const numeric = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const flag = (value: unknown): boolean | undefined => typeof value === 'boolean' ? value : undefined;
export const isCalendarDay = (value: unknown): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export const ticketSnapshotDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' }).format(date);
export const priorTicketSnapshotDay = (day: string, days = 1) => new Date(Date.parse(day) - days * 86_400_000).toISOString().slice(0, 10);
const checkTime = (value: unknown, now: Date): value is string => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) && Date.parse(value) <= now.getTime() + 60_000;
const asObject = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;

function projectMatch(value: unknown): Match | null {
  const source = asObject(value);
  if (!source) return null;
  const homeTeam = text(source.homeTeam, 160), awayTeam = text(source.awayTeam, 160);
  const teams = text(source.teams, 360) || (homeTeam && awayTeam ? homeTeam + ' - ' + awayTeam : '');
  const odds = numeric(source.odds);
  if (!teams || odds === undefined) return null;
  const status = typeof source.status === 'string' && Object.values(TicketStatus).includes(source.status as TicketStatus)
    ? source.status as TicketStatus : undefined;
  return {
    id: optional(source.id, 240), teams, homeTeam, awayTeam,
    league: formatLeagueName(text(source.league, 160)), prediction: text(source.prediction, 120), odds,
    time: text(source.time, 20), eventDate: isCalendarDay(source.eventDate) ? source.eventDate : undefined,
    eventTime: optional(source.eventTime, 20), eventTimeUnknown: flag(source.eventTimeUnknown),
    result: optional(source.result, 50), status, analysis: '',
  };
}

// Use only the already-public settled projection. Explicitly enumerate every
// nested field; no import metadata, notes, private analysis or hidden matches.
export function projectSettledPublicTicket(value: unknown, today: string): Tip | null {
  const source = asObject(value);
  // Older public statistics documents predate the explicit lock flag. The
  // public history mapper exposed their settled results as unlocked.
  if (!source || source.publicationStatus !== TipPublicationStatus.PUBLISHED
    || (source.locked !== undefined && source.locked !== false)
    || !isFinishedForStats(source.status as TicketStatus) || !isCalendarDay(source.date) || source.date > today
    || typeof source.isVip !== 'boolean' || !Array.isArray(source.matches) || !source.matches.length || source.matches.length > 40) return null;
  const id = text(source.id, 240), totalOdds = numeric(source.totalOdds);
  const matches = source.matches.map(projectMatch);
  if (!id || totalOdds === undefined || matches.some(match => !match)) return null;
  const tip: Tip = {
    id, type: source.type === 'safe_pick' || source.type === 'elite_ticket' || source.type === 'vip_monthly' ? source.type : undefined,
    categoryManualOverride: flag(source.categoryManualOverride),
    publicationStatus: TipPublicationStatus.PUBLISHED, locked: false,
    date: source.date, matches: matches as Match[], totalOdds, totalOddsOverride: flag(source.totalOddsOverride),
    status: source.status as TicketStatus, analysis: '', isVip: source.isVip,
    publishedDate: isCalendarDay(source.publishedDate) ? source.publishedDate : undefined,
    publishedAt: optional(source.publishedAt, 40), publishedTime: optional(source.publishedTime, 20),
    createdAt: optional(source.createdAt, 40), updatedAt: optional(source.updatedAt, 40), ticketCode: optional(source.ticketCode, 120),
    ticketType: optional(source.ticketType, 40), stake: numeric(source.stake), unitsStake: numeric(source.unitsStake), result: optional(source.result, 50),
  };
  return hasRealTicketOdds(tip) ? tip : null;
}

export function sanitizePublicTicketArchive(values: readonly unknown[], today: string) {
  const safe = new Map<string, Tip>();
  for (const value of values) {
    const tip = projectSettledPublicTicket(value, today);
    if (tip && !safe.has(tip.id)) safe.set(tip.id, tip);
  }
  return sortTicketsByDate([...safe.values()]);
}

export function ticketSnapshotFreshness(generatedAt: string, latestTicketDate: string, now = new Date()): PublicTicketFreshness {
  return checkTime(generatedAt, now) && now.getTime() - Date.parse(generatedAt) <= PUBLIC_TICKET_STALE_MS
    && isCalendarDay(latestTicketDate) && latestTicketDate >= priorTicketSnapshotDay(ticketSnapshotDay(now), 2) ? 'current' : 'saved';
}
export function homepageCanShowRecentTickets(latestTicketDate: string, now = new Date()) {
  // A generated timestamp never makes old result rows today's records.
  return isCalendarDay(latestTicketDate) && latestTicketDate >= priorTicketSnapshotDay(ticketSnapshotDay(now), HOMEPAGE_RECENT_MAX_AGE_MS / 86_400_000);
}

export function validPublicTicketStats(value: unknown): value is PublicStatsSummary {
  const data = asObject(value), all = asObject(data?.all), categories = asObject(data?.categories);
  return data?.schemaVersion === STATS_SCHEMA && !!all && Number.isFinite(all.completedCount) && Array.isArray(all.monthlyBreakdown)
    && !!categories && ['elite_ticket','safe_pick','vip_monthly'].every(key => {
      const grouped = asObject(categories[key]);
      return grouped && Number.isFinite(grouped.completedCount) && Array.isArray(grouped.monthlyBreakdown);
    });
}

export function parsePublicTicketArchive(value: unknown, now = new Date()): PublicTicketArchive | null {
  const data = asObject(value);
  if (data?.schemaVersion !== PUBLIC_TICKET_SNAPSHOT_SCHEMA || !checkTime(data.generatedAt, now)
    || !Array.isArray(data.tips) || data.tips.length > PUBLIC_TICKET_FULL_LIMIT || data.count !== data.tips.length) return null;
  const tips = sanitizePublicTicketArchive(data.tips, ticketSnapshotDay(now));
  if (!tips.length || tips.length !== data.tips.length || data.latestTicketDate !== tips[0].date) return null;
  return {schemaVersion: PUBLIC_TICKET_SNAPSHOT_SCHEMA, generatedAt: data.generatedAt, latestTicketDate: tips[0].date,
    count: tips.length, tips, freshness: ticketSnapshotFreshness(data.generatedAt, tips[0].date, now)};
}

export function parsePublicTicketSummary(value: unknown, now = new Date()): PublicTicketSummary | null {
  const data = asObject(value), today = ticketSnapshotDay(now);
  if (data?.schemaVersion !== PUBLIC_TICKET_SNAPSHOT_SCHEMA || !checkTime(data.generatedAt, now)
    || !isCalendarDay(data.latestTicketDate) || data.latestTicketDate > today || !isCalendarDay(data.day)
    || !Number.isInteger(data.count) || Number(data.count) < 1 || Number(data.count) > PUBLIC_TICKET_FULL_LIMIT
    || !Array.isArray(data.recentTips) || data.recentTips.length !== Math.min(5, Number(data.count))
    || !validPublicTicketStats(data.stats)) return null;
  const recentTips = sanitizePublicTicketArchive(data.recentTips, today);
  if (recentTips.length !== data.recentTips.length || data.latestTicketDate !== recentTips[0]?.date) return null;
  return {schemaVersion: PUBLIC_TICKET_SNAPSHOT_SCHEMA, generatedAt: data.generatedAt, latestTicketDate: data.latestTicketDate,
    count: Number(data.count), stats: data.stats, recentTips, day: data.day,
    yesterdayWonOdds: data.day === today ? numeric(data.yesterdayWonOdds) ?? null : null,
    freshness: ticketSnapshotFreshness(data.generatedAt, data.latestTicketDate, now)};
}
