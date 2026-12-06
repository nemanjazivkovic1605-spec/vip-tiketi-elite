import { TicketStatus, TipPublicationStatus, type Tip } from '../types.js';
import { getMatchKickoff, parseKickoffInstant } from './kickoff.js';

type TicketSchedule = Pick<Tip, 'date' | 'matches'>;
type TicketAvailability = TicketSchedule & Pick<Tip, 'status' | 'publicationStatus' | 'firstMatchKickoffAt'>;

export function getFirstConfirmedTicketKickoff(tip: TicketSchedule) {
  if (!Array.isArray(tip.matches) || !tip.matches.length) return NaN;
  const kickoffs = tip.matches.map(match => getMatchKickoff(match, tip.date));
  return kickoffs.every(Number.isFinite) ? Math.min(...kickoffs) : NaN;
}

export function getTicketFirstKickoff(tip: TicketAvailability) {
  return tip.firstMatchKickoffAt === undefined
    ? getFirstConfirmedTicketKickoff(tip)
    : parseKickoffInstant(tip.firstMatchKickoffAt);
}

export function isPublishedTicketAwaitingResults(tip: Pick<Tip, 'status' | 'publicationStatus'>) {
  return tip.publicationStatus === TipPublicationStatus.PUBLISHED
    && (tip.status === TicketStatus.PENDING || tip.status === TicketStatus.POSTPONED);
}

export function getTicketSaleState(tip: TicketAvailability, now: Date | number = Date.now()) {
  if (!isPublishedTicketAwaitingResults(tip)) return 'unavailable';
  const kickoff = getTicketFirstKickoff(tip);
  if (!Number.isFinite(kickoff)) return 'unavailable';
  return kickoff <= Number(now) ? 'started' : 'open';
}
