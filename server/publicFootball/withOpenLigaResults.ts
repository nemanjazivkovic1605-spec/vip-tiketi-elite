import type { PublicMatch, PublicSnapshot } from '../../src/types/publicFootball.js';
import { teamKey } from '../freeFootballFeeds.js';
import { readPublishedOpenLigaResults } from './publishedOpenLigaResults.js';
import { snapshotFromMatches } from './store.js';

const allowed = new Set(['germany-bundesliga', 'germany-2-bundesliga', 'germany-3-liga']);
const identity = (match: PublicMatch) =>
  `${match.league.slug}:${match.season.slice(0, 4)}:${teamKey(match.homeTeam)}:${teamKey(match.awayTeam)}`;
const cache = new WeakMap<PublicSnapshot, { at: number; value: PublicSnapshot }>();
type LoadMatches = (now: Date) => PublicMatch[] | Promise<PublicMatch[]>;

export async function withOpenLigaResults(snapshot: PublicSnapshot, now: Date, load: LoadMatches = readPublishedOpenLigaResults): Promise<PublicSnapshot> {
  const at = now.getTime();
  const cached = load === readPublishedOpenLigaResults ? cache.get(snapshot) : undefined;
  if (cached && at >= cached.at && at - cached.at < 60_000) return cached.value;
  const loaded = await load(now);
  // Treat the supplemental data as a separate publisher. The source file is not the
  // cross-provider snapshot; terms and attribution follow it into the rendered view.
  const rows = loaded.filter(row => row.league.country === 'Germany' && allowed.has(row.league.slug)
    && row.sources.length === 1 && row.sources[0] === 'openligadb');
  if (!rows.length) {
    if (load === readPublishedOpenLigaResults) cache.set(snapshot, { at, value: snapshot });
    return snapshot;
  }
  const byMatch = new Map(rows.map(row => [identity(row), row]));
  const unchanged = snapshot.matches.filter(row => {
    const key = identity(row), incoming = byMatch.get(key);
    if (!incoming) return true;
    // A fixture without a score must never replace a verified finished match.
    if (row.status === 'finished' && row.ft.home !== null && incoming.status !== 'finished') {
      byMatch.delete(key);
      return true;
    }
    // A new provider must not break an already published match URL.
    byMatch.set(key, { ...incoming, id: row.id });
    return false;
  });
  const value = snapshotFromMatches([...unchanged, ...byMatch.values()], now, snapshot.truncated, snapshot.excluded, snapshot.provenance, snapshot.collectorSync);
  if (load === readPublishedOpenLigaResults) cache.set(snapshot, { at, value });
  return value;
}
