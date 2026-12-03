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
