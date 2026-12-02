import type { DailyAnalysisItem } from '../src/types.js';
import {
  DAILY_APPROVED_FREE_PROJECTION_FIELDS,
  DAILY_PUBLIC_FREE_PROJECTION_FIELDS,
  freeVisibilityForSlot,
  toApprovedFreeDailyProjection,
  toPublicFreeDailyProjection,
} from '../src/utils/dailyFreeProjection.js';

export type ProjectionMigrationAction = 'set' | 'delete';
export type ProjectionMigrationOperation = {
  collection: 'freeDailyAnalyses' | 'approvedFreeDailyAnalyses';
  id: string;
  action: ProjectionMigrationAction;
  beforeExists: boolean;
  before?: Record<string, unknown>;
  afterExists: boolean;
  after?: Record<string, unknown>;
};

export type DailyFreeProjectionMigrationPlan = {
  id: string;
  status: 'up-to-date' | 'stale' | 'skipped' | 'conflict';
  reason?: string;
  operations: ProjectionMigrationOperation[];
};

const projectionFields: Record<ProjectionMigrationOperation['collection'], Set<string>> = {
  freeDailyAnalyses: new Set(DAILY_PUBLIC_FREE_PROJECTION_FIELDS),
  approvedFreeDailyAnalyses: new Set(DAILY_APPROVED_FREE_PROJECTION_FIELDS),
};

export function hasOnlyDailyFreeProjectionFields(
  collection: ProjectionMigrationOperation['collection'], value: unknown, allowLegacyConfidence = false,
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).every((key) => projectionFields[collection].has(key)
    || (allowLegacyConfidence && key === 'confidence'));
}

const stableValue = (value: unknown): unknown => {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stableValue);
  const timestamp = value as { toDate?: () => Date };
  if (typeof timestamp.toDate === 'function') return timestamp.toDate().toISOString();
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .filter(([, item]) => item !== undefined).map(([key, item]) => [key, stableValue(item)]));
};

export const sameProjectionValue = (left: unknown, right: unknown) =>
  JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));

export function validateDailyFreeMigrationEnvironment(emulatorHost: string | undefined, projectId: string | undefined) {
  if (!emulatorHost || !projectId) throw new Error('Potreban je lokalni FIRESTORE_EMULATOR_HOST i poseban GCLOUD_PROJECT sa sufiksom -test ili -emulator.');
  let hostname = '';
  try { hostname = new URL(`http://${emulatorHost}`).hostname.replace(/^\[|\]$/g, ''); } catch { /* fail closed below */ }
  if (!['localhost', '127.0.0.1', '::1'].includes(hostname)) throw new Error('Migracija je dozvoljena samo ka loopback Firestore emulatoru.');
  if (!/(?:-test|-emulator)$/.test(projectId)) throw new Error('GCLOUD_PROJECT mora biti izolovani test/emulator projekat; produkcioni ID nije dozvoljen.');
  return { emulatorHost, projectId };
}

export function validateDailyFreeProductionEnvironment(input: {
  projectId?: string;
  databaseId?: string;
  configuredProjectId?: string;
  configuredDatabaseId?: string;
  credentialProjectId?: string;
  emulatorHost?: string;
  applying?: boolean;
  confirmedProjectId?: string;
  confirmedDatabaseId?: string;
}) {
  const { projectId, databaseId, configuredProjectId, configuredDatabaseId, credentialProjectId,
    emulatorHost, applying, confirmedProjectId, confirmedDatabaseId } = input;
  if (emulatorHost) throw new Error('Produkcioni režim ne sme koristiti Firestore Emulator.');
  if (!projectId || !databaseId || !configuredProjectId || !configuredDatabaseId || !credentialProjectId) {
    throw new Error('Nedostaje eksplicitni Firebase projekat, baza ili service-account identitet.');
  }
  if (projectId !== configuredProjectId) throw new Error('Produkcioni Firebase projekat ne odgovara projektu aplikacije.');
  if (databaseId !== configuredDatabaseId) throw new Error('Produkcioni Firestore database ID ne odgovara konfiguraciji aplikacije.');
  if (credentialProjectId !== projectId) throw new Error('Service-account pripada drugom Firebase projektu.');
  if (applying && (confirmedProjectId !== projectId || confirmedDatabaseId !== databaseId)) {
    throw new Error('Upis zahteva eksplicitnu potvrdu tačnog Firebase projekta i Firestore baze.');
  }
  return { projectId, databaseId };
}

const stripUndefined = (value: Record<string, unknown>) => Object.fromEntries(
  Object.entries(value).filter(([, entry]) => entry !== undefined),
);

const projectionOperation = (
  collection: ProjectionMigrationOperation['collection'], id: string,
  current: Record<string, unknown> | undefined, expected: Record<string, unknown> | null,
): ProjectionMigrationOperation | null => {
  if (expected && current && sameProjectionValue(current, expected)) return null;
  if (!expected && !current) return null;
  return {
    collection,
    id,
    action: expected ? 'set' : 'delete',
    beforeExists: Boolean(current),
    ...(current ? { before: current } : {}),
    afterExists: Boolean(expected),
    ...(expected ? { after: expected } : {}),
  };
};

export function planDailyFreeProjectionMigration(input: {
  id: string;
  source: Record<string, unknown>;
  publicProjection?: Record<string, unknown>;
  approvedProjection?: Record<string, unknown>;
}): DailyFreeProjectionMigrationPlan {
  const { id, source, publicProjection, approvedProjection } = input;
  const result = (status: DailyFreeProjectionMigrationPlan['status'], reason?: string): DailyFreeProjectionMigrationPlan => ({ id, status, reason, operations: [] });

  if (source.access !== 'FREE') return result('skipped', 'Izvorni tiket nije izričito FREE.');
  if (source.type !== undefined && source.type !== 'FREE' || source.isVip === true) {
    return result('conflict', 'Kategorija izvornog dokumenta nije saglasna sa FREE pristupom.');
  }
  if (source.enabled !== true || source.hidden !== false) {
    return result('skipped', 'Vidljivost nije izričito potvrđena; izvorni enabled/hidden se ne menja.');
  }
  if (source.status === 'HIDDEN') return result('skipped', 'Izvorni tiket je označen kao skriven.');

  const slot = Number(source.freeSlot);
  if (!Number.isInteger(slot) || slot < 1 || slot > 6) return result('conflict', 'Nedostaje validan FREE slot za pouzdano određivanje vidljivosti.');
  const visibility = freeVisibilityForSlot(slot);
  if (source.freeVisibility !== undefined && source.freeVisibility !== visibility) {
    return result('conflict', 'freeVisibility se ne slaže sa slotom; potrebna je ručna provera.');
  }

  const date = typeof source.date === 'string' ? source.date : '';
  const dateIsValid = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (!dateIsValid || !String(source.homeTeam || '').trim() || !String(source.awayTeam || '').trim()
    || !String(source.league || '').trim() || !String(source.prediction || '').trim()
    || !(Number(source.odds) > 1)) {
    return result('conflict', 'Nedostaju osnovni podaci tiketa ili kvota nije validna; projekcija se ne generiše.');
  }

  const candidate = { ...source, id, access: 'FREE', type: 'FREE', freeSlot: slot, freeVisibility: visibility,
    enabled: true, hidden: false } as unknown as DailyAnalysisItem;
  const publicExpected = toPublicFreeDailyProjection(candidate);
  const approvedExpected = slot === 1 ? null : toApprovedFreeDailyProjection(candidate);
  const safePublic = publicExpected ? stripUndefined(publicExpected as unknown as Record<string, unknown>) : null;
  const safeApproved = approvedExpected ? stripUndefined(approvedExpected as unknown as Record<string, unknown>) : null;
  if (publicProjection && !hasOnlyDailyFreeProjectionFields('freeDailyAnalyses', publicProjection, true)
    || approvedProjection && !hasOnlyDailyFreeProjectionFields('approvedFreeDailyAnalyses', approvedProjection, true)) {
    return result('conflict', 'Postojeća projekcija sadrži polja izvan poznate FREE šeme; migracija je ne prepisuje.');
  }
  const safeAnalysis = String(safePublic?.freeAnalysis || safeApproved?.freeAnalysis || '').trim();
  if (!safeAnalysis) return result('conflict', 'Nema nedvosmislene FREE analize za javnu ili odobrenu projekciju.');

  const operations = [
    projectionOperation('freeDailyAnalyses', id, publicProjection, safePublic),
    projectionOperation('approvedFreeDailyAnalyses', id, approvedProjection, safeApproved),
  ].filter((operation): operation is ProjectionMigrationOperation => operation !== null);
  return operations.length ? { id, status: 'stale', operations } : { id, status: 'up-to-date', operations: [] };
}
