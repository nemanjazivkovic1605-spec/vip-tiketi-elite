// Known league files in the official openfootball/football.json CC0 archive.
// Keep event-catalog aliases and archive league pages on the same canonical slug.
export const historicalLeagueSpecs = {
  'en.1': { slug: 'england-premier-league', name: 'Premier League', country: 'England', key: 'soccer_epl' },
  'es.1': { slug: 'spain-la-liga', name: 'La Liga', country: 'Spain', key: 'soccer_spain_la_liga' },
  'es.2': { slug: 'spain-segunda-division', name: 'Segunda División', country: 'Spain', key: 'soccer_spain_segunda_division' },
  'it.1': { slug: 'italy-serie-a', name: 'Serie A', country: 'Italy', key: 'soccer_italy_serie_a' },
  'it.2': { slug: 'italy-serie-b', name: 'Serie B', country: 'Italy', key: 'soccer_italy_serie_b' },
  'fr.1': { slug: 'france-ligue-one', name: 'Ligue 1', country: 'France', key: 'soccer_france_ligue_one' },
  'fr.2': { slug: 'france-ligue-two', name: 'Ligue 2', country: 'France', key: 'soccer_france_ligue_two' },
  'nl.1': { slug: 'netherlands-eredivisie', name: 'Eredivisie', country: 'Netherlands', key: 'soccer_netherlands_eredivisie' },
  'pt.1': { slug: 'portugal-primeira-liga', name: 'Primeira Liga', country: 'Portugal', key: 'soccer_portugal_primeira_liga' },
  'be.1': { slug: 'belgium-first-division-a', name: 'Belgian First Division A', country: 'Belgium', key: 'soccer_belgium_first_div' },
  'at.1': { slug: 'austria-bundesliga', name: 'Austrijska Bundesliga', country: 'Austria', key: 'soccer_austria_bundesliga' },
  'ch.1': { slug: 'switzerland-super-league', name: 'Swiss Super League', country: 'Switzerland', key: 'soccer_switzerland_superleague' },
  'sco.1': { slug: 'scotland-premiership', name: 'Scottish Premiership', country: 'Scotland', key: 'soccer_spl' },
  'tr.1': { slug: 'turkey-super-lig', name: 'Süper Lig', country: 'Turkey', key: 'soccer_turkey_super_league' },
} as const;

const legacySlugs = new Map<string, string>(Object.values(historicalLeagueSpecs)
  .map(x => [`odds-${x.key.slice(7).replaceAll('_', '-')}`, x.slug]));
// Retain the public provider option and old links, but resolve its fixtures and
// statistics against the same league identity as the OpenLigaDB archive.
legacySlugs.set('odds-germany-liga3', 'germany-3-liga');
export const canonicalHistoricalLeague = (input: string) => legacySlugs.get(input) ?? input;
