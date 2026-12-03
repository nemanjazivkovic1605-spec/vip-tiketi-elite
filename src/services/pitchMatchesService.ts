import { withRequestTimeout, type RequestOptions } from '../utils/async';

import { mergePublicDayMatches, type PublicDayMatch } from '../utils/matchFeedIdentity';
export type PublicDateMatch = PublicDayMatch;
type PublicDayResponse = { source: 'pitchapi' | 'fallback' | 'combined'; matches: PublicDateMatch[]; pitchAvailable?: boolean; openLiga?: { matches: PublicDateMatch[] } };

export const pitchMatchesService = {
  async getMatchesForDate(date: string, options: RequestOptions = {}): Promise<{ matches: PublicDateMatch[]; pitchAvailable: boolean; includesOpenLiga: boolean }> {
    return withRequestTimeout(async signal => {
      const response = await fetch('/api/pitch-matches?date=' + encodeURIComponent(date), { signal });
      if (!response.ok) throw new Error('Izvori fudbalskih utakmica trenutno nisu dostupni.');
      const data = await response.json() as PublicDayResponse;
      if (!Array.isArray(data.matches)) throw new Error('Izvori fudbalskih utakmica trenutno nisu dostupni.');
      const openLiga = Array.isArray(data.openLiga?.matches) ? data.openLiga.matches.filter(match => match.source === 'OpenLigaDB' && match.date === date) : [];
      return { matches: mergePublicDayMatches([...openLiga, ...data.matches], date),
        pitchAvailable: data.pitchAvailable ?? data.source === 'pitchapi', includesOpenLiga: openLiga.length > 0 };
    }, options).catch(error => {
      if (options.signal?.aborted) throw error;
      throw new Error('Izvori fudbalskih utakmica trenutno nisu dostupni.');
    });
  },

  async getMatchXg(matchId: string, options: RequestOptions = {}): Promise<{ home: number; away: number } | null> {
    if (!/^m_[A-Za-z0-9]{6}$/.test(matchId)) throw new Error('Neispravan ID utakmice.');
    return withRequestTimeout(async signal => {
      const response = await fetch('/api/pitch-matches?matchId=' + encodeURIComponent(matchId), { signal });
      if (!response.ok) throw new Error('xG trenutno nije dostupan.');
      const body = await response.json() as { xg: { home: number; away: number } | null };
      if (body.xg === null) return null;
      if (!body.xg || ![body.xg.home, body.xg.away].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
        throw new Error('xG trenutno nije dostupan.');
      }
      return body.xg;
    }, options);
  },
};
