import { config as loadDotenv } from 'dotenv';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore, Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import {
  hasOnlyDailyFreeProjectionFields,
  planDailyFreeProjectionMigration,
  sameProjectionValue,
  validateDailyFreeProductionEnvironment,
  type ProjectionMigrationOperation,
} from '../server/dailyFreeProjectionMigration.js';

type ProjectionCollection = ProjectionMigrationOperation['collection'];
type BackupChange = Pick<ProjectionMigrationOperation, 'collection' | 'id' | 'beforeExists' | 'before' | 'afterExists' | 'after'>;
type ProductionBackup = {
  version: 2;
  projectId: string;
  databaseId: string;
  migrationId: string;
  createdAt: string;
  changes: BackupChange[];
};
type PlannedSource = {
  id: string;
  sourceHash: string;
  plan: ReturnType<typeof planDailyFreeProjectionMigration>;
};

const argValue = (prefix: string) => process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
const hasArg = (value: string) => process.argv.includes(value);
const applying = hasArg('--apply');
const rollbackPath = argValue('--rollback=');
const pageSize = Number(argValue('--limit=') || 100);
const afterId = argValue('--after=') || '';
const maxDocuments = Number(argValue('--max-documents=') || 2000);
const PUBLIC_COLLECTION: ProjectionCollection = 'freeDailyAnalyses';
const APPROVED_COLLECTION: ProjectionCollection = 'approvedFreeDailyAnalyses';
const ALLOWED_COLLECTIONS = new Set<ProjectionCollection>([PUBLIC_COLLECTION, APPROVED_COLLECTION]);
const REQUIRED_SOURCE_FIELDS = ['access', 'type', 'freeSlot', 'freeVisibility', 'enabled', 'hidden'];
const REQUIRED_PROJECTION_FIELDS = ['id', 'type', 'access', 'freeSlot', 'freeVisibility', 'enabled', 'hidden', 'publicProjectionVersion', 'sanitizedProjection'];
const RESTRICTED_PROJECTION_FIELDS = new Set(['vipAnalysis', 'analysis', 'reasoning', 'confidence', 'vipConfidence']);

const toBackupValue = (value: unknown): unknown => {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(toBackupValue);
  const timestamp = value as { seconds?: number; nanoseconds?: number; toDate?: () => Date };
  if (typeof timestamp.toDate === 'function' && Number.isInteger(timestamp.seconds)) {
    return { __firestoreTimestamp: { seconds: timestamp.seconds, nanoseconds: timestamp.nanoseconds || 0 } };
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toBackupValue(entry)]));
};

const fromBackupValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(fromBackupValue);
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.__firestoreTimestamp && typeof record.__firestoreTimestamp === 'object') {
    const timestamp = record.__firestoreTimestamp as { seconds: number; nanoseconds: number };
    return new Timestamp(timestamp.seconds, timestamp.nanoseconds);
  }
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, fromBackupValue(entry)]));
};

const canonical = (value: unknown): unknown => {
  const converted = toBackupValue(value);
  if (Array.isArray(converted)) return converted.map(canonical);
  if (converted && typeof converted === 'object') return Object.fromEntries(Object.entries(converted as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
  return converted;
};
const hashValue = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const projectionRef = (db: Firestore, collectionName: ProjectionCollection, id: string) => db.collection(collectionName).doc(id);
const hasAll = (data: Record<string, unknown>, fields: string[]) => fields.every((field) => Object.hasOwn(data, field));
const hasRestrictedFields = (data: Record<string, unknown>) => Object.keys(data).some((key) => RESTRICTED_PROJECTION_FIELDS.has(key));
const stableId = (value: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(value);

const loadTarget = async () => {
  const envFile = argValue('--env-file=');
  loadDotenv(envFile ? { path: path.resolve(envFile), quiet: true } : { quiet: true });
  const appConfig = JSON.parse(await readFile(path.resolve('firebase-applet-config.json'), 'utf8')) as {
    projectId?: string; firestoreDatabaseId?: string;
  };
  const firebaseRc = JSON.parse(await readFile(path.resolve('.firebaserc'), 'utf8')) as { projects?: { default?: string } };
  const projectId = argValue('--project=');
  const databaseId = argValue('--database=');
  const serviceAccountText = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (!serviceAccountText) throw new Error('Nedostaje FIREBASE_SERVICE_ACCOUNT_KEY; produkcijska migracija je zaustavljena.');
  let serviceAccount: { project_id?: string; [key: string]: unknown };
  try { serviceAccount = JSON.parse(serviceAccountText); }
  catch { throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY nije validan JSON; migracija je zaustavljena.'); }
  const expectedProjectId = appConfig.projectId?.trim();
  const expectedDatabaseId = appConfig.firestoreDatabaseId?.trim();
  const firebaseRcProjectId = firebaseRc.projects?.default?.trim();
  if (!expectedProjectId || !expectedDatabaseId || firebaseRcProjectId !== expectedProjectId) {
    throw new Error('firebase-applet-config.json i .firebaserc nemaju saglasan projekat/bazu.');
  }
  const target = validateDailyFreeProductionEnvironment({
    projectId, databaseId, configuredProjectId: expectedProjectId, configuredDatabaseId: expectedDatabaseId,
    credentialProjectId: serviceAccount.project_id, emulatorHost: process.env.FIRESTORE_EMULATOR_HOST,
    applying, confirmedProjectId: argValue('--confirm-project='), confirmedDatabaseId: argValue('--confirm-database='),
  });
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) throw new Error('--limit mora biti ceo broj od 1 do 200.');
  if (!Number.isInteger(maxDocuments) || maxDocuments < 1 || maxDocuments > 20000) throw new Error('--max-documents mora biti ceo broj od 1 do 20000.');
  if (afterId && !stableId(afterId)) throw new Error('--after mora biti bezbedan Firestore document ID.');
  return { ...target, serviceAccount };
};

async function readAllByField(db: Firestore, field: 'access' | 'type', limit: number) {
  const output = new Map<string, DocumentData>();
  let cursor = '';
  while (true) {
    let query = db.collection('dailyAnalyses').where(field, '==', 'FREE').orderBy(FieldPath.documentId()).limit(limit);
    if (cursor) query = query.startAfter(db.collection('dailyAnalyses').doc(cursor));
    const page = await query.get();
    if (!page.size) break;
    for (const document of page.docs) output.set(document.id, document.data());
    cursor = page.docs.at(-1)!.id;
    if (page.size < limit) break;
    if (output.size > maxDocuments) throw new Error('Broj dnevnih FREE izvora prelazi --max-documents; nema upisa. Povećaj limit posle pregleda.');
  }
  return output;
}

async function readCollection(db: Firestore, collectionName: ProjectionCollection, limit: number) {
  const output = new Map<string, DocumentData>();
  let cursor = '';
  while (true) {
    let query = db.collection(collectionName).orderBy(FieldPath.documentId()).limit(limit);
    if (cursor) query = query.startAfter(db.collection(collectionName).doc(cursor));
    const page = await query.get();
    if (!page.size) break;
    for (const document of page.docs) output.set(document.id, document.data());
    cursor = page.docs.at(-1)!.id;
    if (page.size < limit) break;
    if (output.size > maxDocuments) throw new Error(`Kolekcija ${collectionName} prelazi --max-documents; nema upisa.`);
  }
  return output;
}

async function buildAudit(db: Firestore) {
  const [byAccess, byType, publicProjections, approvedProjections] = await Promise.all([
    readAllByField(db, 'access', pageSize), readAllByField(db, 'type', pageSize),
    readCollection(db, PUBLIC_COLLECTION, pageSize), readCollection(db, APPROVED_COLLECTION, pageSize),
  ]);
  const sources = new Map([...byAccess, ...byType]);
  const allIds = [...sources.keys()].sort((a, b) => a.localeCompare(b));
  const prepared: PlannedSource[] = [];
  const counts = {
    sourceDocuments: sources.size,
    sourceWithPrivateVipAnalysis: 0,
    publicProjectionDocuments: publicProjections.size,
    approvedProjectionDocuments: approvedProjections.size,
    publicMissingSanitizedProjection: 0,
    approvedMissingSanitizedProjection: 0,
    publicMissingProjectionVersion: 0,
    approvedMissingProjectionVersion: 0,
    sourceMissingVisibilityFields: 0,
    publicMissingVisibilityFields: 0,
    approvedMissingVisibilityFields: 0,
    publicDocumentsWithRestrictedFields: 0,
    approvedDocumentsWithRestrictedFields: 0,
    orphanPublicProjections: 0,
    orphanApprovedProjections: 0,
    upToDate: 0,
    stale: 0,
    skipped: 0,
    conflicts: 0,
    plannedWrites: 0,
  };
  const review: Array<{ id: string; status: string; reason: string }> = [];

  for (const [id, data] of publicProjections) {
    if (data.sanitizedProjection !== true) counts.publicMissingSanitizedProjection++;
    if (data.publicProjectionVersion !== 1) counts.publicMissingProjectionVersion++;
    if (!hasAll(data, REQUIRED_PROJECTION_FIELDS)) counts.publicMissingVisibilityFields++;
    if (hasRestrictedFields(data) || !hasOnlyDailyFreeProjectionFields(PUBLIC_COLLECTION, data, true)) counts.publicDocumentsWithRestrictedFields++;
    if (!sources.has(id)) counts.orphanPublicProjections++;
  }
  for (const [id, data] of approvedProjections) {
    if (data.sanitizedProjection !== true) counts.approvedMissingSanitizedProjection++;
    if (data.publicProjectionVersion !== 1) counts.approvedMissingProjectionVersion++;
    if (!hasAll(data, REQUIRED_PROJECTION_FIELDS)) counts.approvedMissingVisibilityFields++;
    if (hasRestrictedFields(data) || !hasOnlyDailyFreeProjectionFields(APPROVED_COLLECTION, data, true)) counts.approvedDocumentsWithRestrictedFields++;
    if (!sources.has(id)) counts.orphanApprovedProjections++;
  }

  for (const id of allIds) {
    const source = sources.get(id)!;
    const publicProjection = publicProjections.get(id);
    const approvedProjection = approvedProjections.get(id);
    if (typeof source.vipAnalysis === 'string' && source.vipAnalysis.trim()) counts.sourceWithPrivateVipAnalysis++;
    if (!hasAll(source, REQUIRED_SOURCE_FIELDS)) counts.sourceMissingVisibilityFields++;
    const plan = planDailyFreeProjectionMigration({ id, source,
      ...(publicProjection ? { publicProjection } : {}), ...(approvedProjection ? { approvedProjection } : {}) });
    prepared.push({ id, sourceHash: hashValue(source), plan });
    counts[plan.status === 'up-to-date' ? 'upToDate' : plan.status === 'stale' ? 'stale' : plan.status === 'skipped' ? 'skipped' : 'conflicts']++;
    counts.plannedWrites += plan.operations.length;
    if (plan.status === 'skipped' || plan.status === 'conflict') review.push({ id, status: plan.status, reason: plan.reason || '' });
  }

  const sourceSet = new Set(allIds);
  const pageSources = allIds.filter(id => !afterId || id > afterId).slice(0, pageSize);
  const pageSet = new Set(pageSources);
  const pagePlans = prepared.filter((entry) => pageSet.has(entry.id));
  const pageWrites = pagePlans.reduce((sum, entry) => sum + entry.plan.operations.length, 0);
  const planFingerprint = hashValue(pagePlans.map(({ id, sourceHash, plan }) => ({ id, sourceHash, status: plan.status, operations: plan.operations })));
  const nextCursor = allIds.filter(id => !afterId || id > afterId).length > pageSources.length ? pageSources.at(-1) || null : null;
  const allPublicIds = [...publicProjections.keys()];
  const allApprovedIds = [...approvedProjections.keys()];
  return {
    counts, prepared, pagePlans, pageWrites, planFingerprint, nextCursor,
    orphanIds: {
      public: allPublicIds.filter(id => !sourceSet.has(id)).slice(0, 100),
      approved: allApprovedIds.filter(id => !sourceSet.has(id)).slice(0, 100),
    },
    review: review.slice(0, 200),
  };
}

const outsideRepository = (directory: string) => {
  const root = path.resolve(process.cwd());
  const target = path.resolve(directory);
  const relative = path.relative(root, target);
  return Boolean(relative && relative !== '.' && (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)));
};

async function writeVerifiedBackup(target: { projectId: string; databaseId: string }, changes: BackupChange[], backupDirectory: string, migrationId: string) {
  if (!outsideRepository(backupDirectory)) throw new Error('Backup direktorijum mora biti izvan Git repozitorijuma.');
  await mkdir(path.resolve(backupDirectory), { recursive: true });
  const backup: ProductionBackup = { version: 2, ...target, migrationId, createdAt: new Date().toISOString(),
    changes: changes.map((change) => ({ ...change,
      ...(change.before ? { before: toBackupValue(change.before) as Record<string, unknown> } : {}),
      ...(change.after ? { after: toBackupValue(change.after) as Record<string, unknown> } : {}),
    })) };
  const filename = `daily-free-projection-${migrationId}.json`;
  const backupPath = path.join(path.resolve(backupDirectory), filename);
  const contents = JSON.stringify(backup);
  await writeFile(backupPath, contents, { flag: 'wx', mode: 0o600 });
  const diskContents = await readFile(backupPath, 'utf8');
  if (createHash('sha256').update(diskContents).digest('hex') !== createHash('sha256').update(contents).digest('hex')) {
    throw new Error('Verifikacija produkcijskog backupa nije uspela; upis je zaustavljen.');
  }
  return { backupPath, backupSha256: createHash('sha256').update(diskContents).digest('hex') };
}

async function applyPlan(db: Firestore, prepared: PlannedSource[]) {
  let appliedOperations = 0, concurrentChanges = 0, failed = 0;
  for (const entry of prepared) {
    if (entry.plan.status !== 'stale') continue;
    try {
      const didApply = await db.runTransaction(async (transaction) => {
        const sourceRef = db.collection('dailyAnalyses').doc(entry.id);
        const publicRef = db.collection(PUBLIC_COLLECTION).doc(entry.id);
        const approvedRef = db.collection(APPROVED_COLLECTION).doc(entry.id);
        const [source, publicDoc, approvedDoc] = await Promise.all([
          transaction.get(sourceRef), transaction.get(publicRef), transaction.get(approvedRef),
        ]);
        if (!source.exists || hashValue(source.data() || {}) !== entry.sourceHash) return false;
        const freshPlan = planDailyFreeProjectionMigration({ id: entry.id, source: source.data() || {},
          ...(publicDoc.exists ? { publicProjection: publicDoc.data() || {} } : {}),
          ...(approvedDoc.exists ? { approvedProjection: approvedDoc.data() || {} } : {}) });
        if (freshPlan.status !== 'stale' || !sameProjectionValue(freshPlan.operations, entry.plan.operations)) return false;
        for (const operation of freshPlan.operations) {
          const ref = projectionRef(db, operation.collection, operation.id);
          if (operation.action === 'set') transaction.set(ref, operation.after as DocumentData);
          else transaction.delete(ref);
        }
        return true;
      });
      didApply ? appliedOperations += entry.plan.operations.length : concurrentChanges++;
    } catch { failed++; }
  }
  return { appliedOperations, concurrentChanges, failed };
}

async function rollbackBackup(db: Firestore, target: { projectId: string; databaseId: string }, file: string, expectedSha: string) {
  const backupPath = path.resolve(file);
  const content = await readFile(backupPath, 'utf8');
  const actualSha = createHash('sha256').update(content).digest('hex');
  if (!expectedSha || expectedSha !== actualSha) throw new Error('Rollback zahteva tačan --confirm-backup-sha256 iz verifikovanog backupa.');
  const backup = JSON.parse(content) as ProductionBackup;
  if (backup.version !== 2 || backup.projectId !== target.projectId || backup.databaseId !== target.databaseId
    || !backup.migrationId || !Array.isArray(backup.changes)) throw new Error('Backup nije validan za potvrđeni projekat i bazu.');
  if (backup.changes.some((change) => !ALLOWED_COLLECTIONS.has(change.collection) || !stableId(change.id)
    || typeof change.beforeExists !== 'boolean' || typeof change.afterExists !== 'boolean'
    || change.beforeExists && (!change.before || !hasOnlyDailyFreeProjectionFields(change.collection, change.before, true))
    || change.afterExists && (!change.after || !hasOnlyDailyFreeProjectionFields(change.collection, change.after)))) {
    throw new Error('Backup sadrži putanje ili podatke izvan poznate FREE projekcione šeme.');
  }
  let restored = 0, conflicts = 0, failed = 0;
  for (const change of [...backup.changes].reverse()) {
    try {
      const didRestore = await db.runTransaction(async (transaction) => {
        const ref = projectionRef(db, change.collection, change.id);
        const current = await transaction.get(ref);
        if (change.afterExists) {
          if (!current.exists || !sameProjectionValue(current.data(), fromBackupValue(change.after))) return false;
        } else if (current.exists) return false;
        if (change.beforeExists) transaction.set(ref, fromBackupValue(change.before) as DocumentData);
        else transaction.delete(ref);
        return true;
      });
      didRestore ? restored++ : conflicts++;
    } catch { failed++; }
  }
  return { restored, conflicts, failed, migrationId: backup.migrationId };
}

async function main() {
  if (!hasArg('--production')) throw new Error('Ovaj skript zahteva eksplicitni --production režim.');
  const target = await loadTarget();
  const app = getApps()[0] || initializeApp({ credential: cert(target.serviceAccount as any), projectId: target.projectId });
  const db = getFirestore(app, target.databaseId);
  if (rollbackPath) {
    if (!applying) throw new Error('Rollback je upisna operacija i zahteva --apply.');
    const result = await rollbackBackup(db, target, rollbackPath, argValue('--confirm-backup-sha256=') || '');
    console.log(JSON.stringify({ mode: 'production-rollback', ...result }, null, 2));
    return;
  }

  const audit = await buildAudit(db);
  const counts = { ...audit.counts, pageSourceDocuments: audit.pagePlans.length, pagePlannedWrites: audit.pageWrites };
  const report = {
    mode: applying ? 'production-apply' : 'production-dry-run',
    projectId: target.projectId, databaseId: target.databaseId,
    counts, planFingerprint: audit.planFingerprint, nextCursor: audit.nextCursor,
    orphanProjectionIds: audit.orphanIds, manualReview: audit.review,
  };
  if (!applying) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (!argValue('--confirm-fingerprint=') || argValue('--confirm-fingerprint=') !== audit.planFingerprint) {
    throw new Error('Plan se promenio ili fingerprint nije potvrđen; izvrši ponovo dry-run i ne vrši upis.');
  }
  const backupDirectory = argValue('--backup-dir=');
  if (!backupDirectory) throw new Error('Produkcijski apply zahteva --backup-dir van repozitorijuma.');
  const pageIds = new Set(audit.pagePlans.map(({ id }) => id));
  const operations = audit.pagePlans.filter(({ plan }) => plan.status === 'stale').flatMap(({ plan }) => plan.operations);
  if (operations.length > 400) throw new Error('Plan prelazi 400 Firestore operacija za jednu stranicu; smanji --limit.');
  const migrationId = argValue('--migration-id=') || `daily-free-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(migrationId)) throw new Error('--migration-id sadrži nedozvoljen format.');
  const { backupPath, backupSha256 } = operations.length
    ? await writeVerifiedBackup(target, operations, backupDirectory, migrationId)
    : { backupPath: null, backupSha256: null };
  const applied = operations.length ? await applyPlan(db, audit.pagePlans.filter(({ id }) => pageIds.has(id)))
    : { appliedOperations: 0, concurrentChanges: 0, failed: 0 };
  console.log(JSON.stringify({ ...report, backupPath, backupSha256, ...applied }, null, 2));
}

main().catch((error) => {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : 'migration_aborted';
  const message = error instanceof Error ? error.message : 'Migracija je prekinuta.';
  console.error(JSON.stringify({ status: 'blocked_or_failed', code, message }));
  process.exitCode = 1;
});
