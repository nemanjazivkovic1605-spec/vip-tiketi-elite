import type { CollectorDataset } from '../server/publicFootball/collector.js';
import { addDays, localDate, validDate } from '../server/sportsApi.js';

type State = 'ready' | 'stale' | 'unavailable' | 'error' | 'no-upcoming';
type LeagueDiagnostic = {
  name: string;
  state: State;
  latestResult: string | null;
  upcoming: number;
  eligibleRows: number;
};

const scorePair = ({ home, away }: { home: number | null; away: number | null }) =>
  home !== null && away !== null && Number.isInteger(home) && Number.isInteger(away) && home >= 0 && away >= 0;

export function summarizeCollectorLeagues(
  source: CollectorDataset[],
  filtered: CollectorDataset[],
  today: string,
  lookaheadDays: number,
): LeagueDiagnostic[] {
  const to = addDays(today, lookaheadDays);
  return source.map((dataset, index) => {
    const staged = filtered[index];
    let latestResult: string | null = null;
    let upcoming = 0;
    for (const record of dataset.records) {
      if (record.provider !== 'openfootball' || record.environment !== 'real') continue;
      const kickoff = record.kickoffAt ? new Date(record.kickoffAt) : null;
      const day = kickoff && Number.isFinite(kickoff.getTime()) ? localDate(kickoff) : record.matchDate || '';
      if (!validDate(day)) continue;
      const hasScore = scorePair(record.ft);
      if (record.status === 'finished' && hasScore && day <= today && (!latestResult || day > latestResult)) latestResult = day;
      if (day >= today && day <= to && !['finished', 'postponed', 'canceled'].includes(record.status) && !hasScore) upcoming++;
    }
    const state: State = dataset.state !== 'available' ? dataset.state
      : staged?.state !== 'available' ? 'stale'
      : upcoming === 0 ? 'no-upcoming' : 'ready';
    return { name: dataset.name, state, latestResult, upcoming, eligibleRows: staged?.records.length || 0 };
  });
}

const labels: Record<State, string> = {
  ready: 'Kandidat za proveru i upis',
  stale: 'Zastarelo (isključeno iz upisa)',
  unavailable: 'Izvor ne pokriva ligu/sezonu',
  error: 'Greška pri preuzimanju',
  'no-upcoming': 'Nema predstojećih u prozoru',
};
const plainCell = (text: string) => text.replace(/[^\p{L}\p{N} .()/:-]/gu, ' ').trim().slice(0, 80);

export function collectorLeagueSummary(rows: LeagueDiagnostic[]) {
  if (!rows.length) return '';
  return [
    '', '#### Pokrivenost po ligi (OpenFootball)', '',
    '| Liga | Status izvora | Poslednji potvrđeni rezultat | Predstojeći u izvoru | Redovi posle filtera |',
    '| --- | --- | --- | ---: | ---: |',
    ...rows.map(row => `| ${plainCell(row.name)} | ${labels[row.state]} | ${row.latestResult ?? 'Nema'} | ${row.upcoming} | ${row.eligibleRows} |`),
    '',
    'Predstojeći redovi iz zastarelog izvora nisu potvrđen raspored. Upis i dalje zahteva globalnu proveru svežine.',
    '',
  ].join('\n');
}
