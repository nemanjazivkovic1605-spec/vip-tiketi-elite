import { type Tip, TicketStatus, TipPublicationStatus } from '../../types.js';

export const mapTicketForPublic = (tip: Tip): Tip => {
  // Import provenance/original rows are admin-only, including on settled tickets.
  if (tip.historicalImport || tip.adminImportRef) {
    const { historicalImport: _privateImport, adminImportRef: _privateReference, ...publicTip } = tip;
    return mapTicketForPublic(publicTip);
  }
  if (tip.status === TicketStatus.PENDING || tip.status === TicketStatus.POSTPONED) {
    return {
      ...tip,
      locked: true,
      analysis: '',
      result: '',
      totalOdds: 1,
      totalOddsOverride: false,
      matches: [{
        id: `${tip.id}-locked`,
        externalMatchId: '',
        teams: 'Meč zaključan',
        homeTeam: '',
        awayTeam: '',
        league: '',
        prediction: '',
        odds: 1,
        time: '',
        result: '',
        status: tip.status,
        analysis: '',
      }],
    };
  }

  return {
    ...tip,
    locked: false,
    analysis: '',
    matches: tip.matches.map((match) => ({
      ...match,
      analysis: '',
    })),
  };
};

export const mapSafePickForPublic = (tip: Tip): Tip => {
  const matches = tip.matches.map((match) => ({
    id: match.id,
    externalMatchId: match.externalMatchId,
    teams: match.teams,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    league: match.league,
    prediction: match.prediction,
    odds: match.odds,
    time: match.time,
    eventDate: match.eventDate,
    eventTime: match.eventTime,
    homeLogo: (match as typeof match & { homeLogo?: string }).homeLogo,
    awayLogo: (match as typeof match & { awayLogo?: string }).awayLogo,
    result: match.result,
    status: match.status,
    analysis: '',
  }));
  return {
    id: tip.id,
    type: 'safe_pick',
    source: tip.source,
    fixtureId: tip.fixtureId,
    publicationStatus: tip.publicationStatus,
    publishedDate: tip.publishedDate,
    publishedTime: tip.publishedTime,
    publishedAt: tip.publishedAt,
    ticketCode: tip.ticketCode,
    createdAt: tip.createdAt,
    updatedAt: tip.updatedAt,
    date: tip.date,
    matches,
    totalOdds: tip.totalOdds,
    totalOddsOverride: tip.totalOddsOverride,
    ticketType: tip.ticketType,
    stake: tip.stake,
    unitsStake: tip.unitsStake,
    status: tip.status,
    result: tip.result,
    isVip: false,
    locked: false,
    analysis: '',
  };
};

export const mapTicketForFree = (tip: Tip): Tip =>
  tip.isVip ? mapTicketForPublic(tip) : mapTicketForVip(tip);

export const mapTicketForVip = (tip: Tip): Tip => {
  const { historicalImport: _privateImport, adminImportRef: _privateReference, ...visibleTip } = tip;
  return visibleTip;
};

export const mapTicketForAdmin = (tip: Tip): Tip => tip;

export const mapActiveTicketForAccess = (summary: Tip, full: Tip | null, access: { canAccessFree: boolean; canAccessVip: boolean; purchasedTicketIds?: readonly string[] }): Tip => {
  if (full?.id === summary.id && full.type === 'safe_pick' && full.isVip === false && full.locked === false
    && [TicketStatus.PENDING, TicketStatus.POSTPONED].includes(full.status)) return full;
  if (full?.id === summary.id && full.publicationStatus === TipPublicationStatus.PUBLISHED
    && [TicketStatus.PENDING, TicketStatus.POSTPONED].includes(full.status)
    && (access.canAccessVip || access.canAccessFree && (full.isVip === false || access.purchasedTicketIds?.includes(full.id)))) return full;
  return mapTicketForPublic(summary);
};
