import type { MatchObservation } from '../../src/types/footballAnalytics.js';

export type CollectorSourceDataset = {
  name: string;
  state: 'available' | 'unavailable' | 'error';
  records: MatchObservation[];
  reason?: string;
};

export function openLigaDBCollectorSourceEnabled(optIn: boolean, sourcePolicyAllowed: boolean) {
  return optIn && sourcePolicyAllowed;
}

export function collectorSourceIncluded(provider: string, openLigaDBEnabled: boolean) {
  if (provider === 'openfootball') return true;
  if (provider === 'openligadb') return openLigaDBEnabled;
  return false;
}

export function filterCollectorSourceDatasets<T extends CollectorSourceDataset>(datasets: T[], openLigaDBEnabled: boolean): T[] {
  return datasets.flatMap(dataset => {
    const records = dataset.records.filter(record => collectorSourceIncluded(record.provider, openLigaDBEnabled));
    if (dataset.records.length > 0 && records.length === 0) return [];
    return [{ ...dataset, records }];
  });
}

export function shouldWritePublicCollector(
  eventName: string | undefined,
  manualConfirmation: string | undefined,
  dailyAutomationEnabled: string | undefined,
) {
  if (eventName === 'schedule') return dailyAutomationEnabled === 'true';
  if (eventName === 'workflow_dispatch') return manualConfirmation === 'true';
  return false;
}

export function collectorFixtureIdentity(leagueId: string, season: string, home: string, away: string, date: string) {
  const normalizeName = (value: string) => value.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase()
    .replace(/\\b(fc|afc|cf|sc)\\b/g, '').replace(/[^a-z0-9]/g, '');
  return [leagueId, season, normalizeName(home), normalizeName(away), date].join(':');
}
