export const ODDS_CACHE_TTL_MS = 5 * 60_000;
export const MAX_ODDS_AGE_MS = 15 * 60_000;
// API-Football refreshes its pre-match feed every three hours.
export const API_FOOTBALL_MAX_ODDS_AGE_MS = 3 * 60 * 60_000;

export const isFreshOddsTimestamp = (timestamp: string | undefined, now = new Date(), maxAge = MAX_ODDS_AGE_MS) => {
  if (!timestamp) return false;
  const quotedAt = Date.parse(timestamp);
  return Number.isFinite(quotedAt) && quotedAt <= now.getTime() + 60_000
    && now.getTime() - quotedAt <= maxAge;
};
