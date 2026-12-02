import test from 'node:test';
import assert from 'node:assert/strict';
import { hasOnlyDailyFreeProjectionFields, planDailyFreeProjectionMigration, validateDailyFreeMigrationEnvironment,
  validateDailyFreeProductionEnvironment } from '../server/dailyFreeProjectionMigration.ts';

const source = (patch: Record<string, unknown> = {}) => ({
  access: 'FREE', type: 'FREE', sport: 'football', status: 'ACTIVE', date: '2099-11-10', time: '18:00', kickoffTime: '18:00',
  league: 'Isolated Test League', homeTeam: 'Isolated Alpha', awayTeam: 'Isolated Beta', prediction: '1X', odds: 1.45,
  freeAnalysis: 'Isolated fixture analysis. This text exists exclusively as a test fixture and is not factual production content.',
  reasoning: '', analysis: '', freeSlot: 1, freeVisibility: 'PUBLIC_FULL', enabled: true, hidden: false,
  confidence: 82, vipAnalysis: '', ...patch,
});

test('migration plans only allowlisted FREE projections and is idempotent when rerun', () => {
  const first = planDailyFreeProjectionMigration({ id: 'free-test-1', source: source() });
  assert.equal(first.status, 'stale');
  assert.deepEqual(first.operations.map((operation) => [operation.collection, operation.action]), [['freeDailyAnalyses', 'set']]);
  assert.equal(first.operations[0].after?.confidence, undefined);
  assert.equal(first.operations[0].after?.sanitizedProjection, true);
  assert.equal(first.operations[0].after?.vipAnalysis, undefined);
  assert.equal(first.operations[0].after?.freeAnalysis, source().freeAnalysis);
  const second = planDailyFreeProjectionMigration({ id: 'free-test-1', source: source(),
    publicProjection: first.operations[0].after });
  assert.equal(second.status, 'up-to-date');
  assert.deepEqual(second.operations, []);
});

test('approved slots receive a separate allowlisted projection; stale public index is removed only when schema is known', () => {
  const publicPick = planDailyFreeProjectionMigration({ id: 'free-test-2', source: source({ freeSlot: 2, freeVisibility: 'PUBLIC_PICK' }) });
  assert.equal(publicPick.status, 'stale');
  assert.deepEqual(publicPick.operations.map((operation) => [operation.collection, operation.action]), [
    ['freeDailyAnalyses', 'set'], ['approvedFreeDailyAnalyses', 'set'],
  ]);
  assert.equal(publicPick.operations[0].after?.freeAnalysis, undefined);
  assert.equal(publicPick.operations[1].after?.freeAnalysis, source().freeAnalysis);
  const slotFour = planDailyFreeProjectionMigration({ id: 'free-test-4', source: source({ freeSlot: 4, freeVisibility: 'APPROVED' }),
    publicProjection: publicPick.operations[0].after });
  assert.equal(slotFour.status, 'stale');
  assert.deepEqual(slotFour.operations.map((operation) => [operation.collection, operation.action]), [
    ['freeDailyAnalyses', 'delete'], ['approvedFreeDailyAnalyses', 'set'],
  ]);
});

test('migration never enables/unhides sources and skips ambiguous visibility or mismatched categories', () => {
  assert.equal(planDailyFreeProjectionMigration({ id: 'hidden', source: source({ hidden: true }) }).status, 'skipped');
  assert.equal(planDailyFreeProjectionMigration({ id: 'disabled', source: source({ enabled: false }) }).status, 'skipped');
  assert.equal(planDailyFreeProjectionMigration({ id: 'vip', source: source({ access: 'VIP' }) }).status, 'skipped');
  assert.equal(planDailyFreeProjectionMigration({ id: 'missing-slot', source: source({ freeSlot: undefined }) }).status, 'conflict');
  assert.equal(planDailyFreeProjectionMigration({ id: 'mismatch', source: source({ freeSlot: 4, freeVisibility: 'PUBLIC_FULL' }) }).status, 'conflict');
  assert.equal(planDailyFreeProjectionMigration({ id: 'category', source: source({ type: 'VIP' }) }).status, 'conflict');
  assert.equal(planDailyFreeProjectionMigration({ id: 'bad-odds', source: source({ odds: 1 }) }).status, 'conflict');
  assert.equal(planDailyFreeProjectionMigration({ id: 'bad-date', source: source({ date: '2099-02-30' }) }).status, 'conflict');
  assert.equal(planDailyFreeProjectionMigration({ id: 'no-analysis', source: source({ freeAnalysis: '', vipAnalysis: 'must not leak' }) }).status, 'conflict');
});

test('legacy confidence is removed but unknown projection fields that could contain VIP data are conflicts', () => {
  const projected = planDailyFreeProjectionMigration({ id: 'free-test-1', source: source(), publicProjection: {
    id: 'free-test-1', access: 'FREE', type: 'FREE', publicProjectionVersion: 1, freeVisibility: 'PUBLIC_FULL',
    freeSlot: 1, date: '2099-11-10', enabled: true, hidden: false, confidence: 82,
  } });
  assert.equal(projected.status, 'stale');
  assert.equal(projected.operations[0].after?.confidence, undefined);
  const leaked = planDailyFreeProjectionMigration({ id: 'free-test-1', source: source(), publicProjection: {
    ...projected.operations[0].after, vipAnalysis: 'private legacy text',
  } });
  assert.equal(leaked.status, 'conflict');
  assert.match(leaked.reason || '', /izvan poznate FREE šeme/);
  assert.deepEqual(leaked.operations, []);
});

test('public and approved migration backups enforce separate field allowlists', () => {
  const publicProjection = planDailyFreeProjectionMigration({ id: 'free-test-1', source: source() }).operations[0].after!;
  assert.equal(hasOnlyDailyFreeProjectionFields('freeDailyAnalyses', { ...publicProjection, confidence: 82 }, true), true);
  assert.equal(hasOnlyDailyFreeProjectionFields('freeDailyAnalyses', { ...publicProjection, analysis: 'private-only' }, true), false);
  assert.equal(hasOnlyDailyFreeProjectionFields('approvedFreeDailyAnalyses', { ...publicProjection, analysis: 'approved free text' }), true);
  assert.equal(hasOnlyDailyFreeProjectionFields('approvedFreeDailyAnalyses', { ...publicProjection, vipAnalysis: 'private' }), false);
});

test('migration target validation allows only loopback emulator and an isolated test project', () => {
  assert.deepEqual(validateDailyFreeMigrationEnvironment('127.0.0.1:8080', 'elite-daily-test'), {
    emulatorHost: '127.0.0.1:8080', projectId: 'elite-daily-test',
  });
  assert.throws(() => validateDailyFreeMigrationEnvironment(undefined, 'elite-daily-test'), /Potreban je lokalni/);
  assert.throws(() => validateDailyFreeMigrationEnvironment('firestore.googleapis.com:443', 'elite-daily-test'), /loopback/);
  assert.throws(() => validateDailyFreeMigrationEnvironment('localhost:8080', 'gen-lang-client-0725605050'), /izolovani test/);
});

test('production migration requires exact app project/database, matching service account and explicit apply confirmations', () => {
  const target = { projectId: 'gen-lang-client-0725605050', databaseId: 'ai-studio-test-db',
    configuredProjectId: 'gen-lang-client-0725605050', configuredDatabaseId: 'ai-studio-test-db',
    credentialProjectId: 'gen-lang-client-0725605050' };
  assert.deepEqual(validateDailyFreeProductionEnvironment(target), {
    projectId: target.projectId, databaseId: target.databaseId,
  });
  assert.deepEqual(validateDailyFreeProductionEnvironment({ ...target, applying: true,
    confirmedProjectId: target.projectId, confirmedDatabaseId: target.databaseId }), {
    projectId: target.projectId, databaseId: target.databaseId,
  });
  assert.throws(() => validateDailyFreeProductionEnvironment({ ...target, emulatorHost: '127.0.0.1:8080' }), /ne sme koristiti Firestore Emulator/);
  assert.throws(() => validateDailyFreeProductionEnvironment({ ...target, projectId: 'other-project' }), /ne odgovara projektu aplikacije/);
  assert.throws(() => validateDailyFreeProductionEnvironment({ ...target, databaseId: '(default)' }), /database ID ne odgovara/);
  assert.throws(() => validateDailyFreeProductionEnvironment({ ...target, credentialProjectId: 'other-project' }), /pripada drugom Firebase projektu/);
  assert.throws(() => validateDailyFreeProductionEnvironment({ ...target, applying: true }), /eksplicitnu potvrdu/);
});
