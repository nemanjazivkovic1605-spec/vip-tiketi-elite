import 'dotenv/config';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore, Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import {
  hasOnlyDailyFreeProjectionFields,
  planDailyFreeProjectionMigration,
  sameProjectionValue,
  validateDailyFreeMigrationEnvironment,
  type ProjectionMigrationOperation,
} from '../server/dailyFreeProjectionMigration.js';

type BackupChange = Pick<ProjectionMigrationOperation, 'collection' | 'id' | 'beforeExists' | 'before' | 'afterExists' | 'after'>;
type MigrationBackup = { version: 2; projectId: string; databaseId: string; migrationId: string; createdAt: string; changes: BackupChange[] };

const argValue = (prefix: string) => process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
const applying = process.argv.includes('--apply');
const rollbackPath = argValue('--rollback=');
const limit = Number(argValue('--limit=') || 200);
const afterId = argValue('--after=');

const requireLocalEmulator = () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const projectId = process.env.GCLOUD_PROJECT;
  validateDailyFreeMigrationEnvironment(host, projectId);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('--limit mora biti ceo broj od 1 do 200.');
  if (afterId && (afterId.includes('/') || afterId.length > 128)) throw new Error('--after mora biti ID jednog dokumenta.');
  return { host, projectId };
};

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
  if (converted && typeof converted === 'object') return Object.fromEntries(Object.entries(converted)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
  return converted;
};
const fingerprint = (value: DocumentData) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const projectionRef = (db: Firestore, collection: BackupChange['collection'], id: string) => db.collection(collection).doc(id);

async function runRollback(db: Firestore, projectId: string, databaseId: string, filePath: string) {
  if (!applying) throw new Error('Rollback je upisna operacija i zahteva eksplicitni --apply.');
  const backup = JSON.parse(await readFile(path.resolve(filePath), 'utf8')) as MigrationBackup;
  if (backup.version !== 2 || backup.projectId !== projectId || backup.databaseId !== databaseId || !backup.migrationId
    || !Array.isArray(backup.changes)) throw new Error('Backup nije validan za ovaj emulator projekat i bazu.');
  if (backup.changes.some((change) => !['freeDailyAnalyses', 'approvedFreeDailyAnalyses'].includes(change.collection)
    || !/^[a-zA-Z0-9_\-]{1,128}$/.test(change.id)
    || typeof change.beforeExists !== 'boolean' || typeof change.afterExists !== 'boolean'
    || change.beforeExists && (!change.before || typeof change.before !== 'object')
    || change.afterExists && (!change.after || typeof change.after !== 'object')
    || change.beforeExists && !hasOnlyDailyFreeProjectionFields(change.collection, change.before, true)
    || change.afterExists && !hasOnlyDailyFreeProjectionFields(change.collection, change.after))) {
    throw new Error('Backup sadrži putanje ili vrednosti izvan podržane FREE projekcione šeme.');
  }
  let restored = 0, conflicts = 0, failed = 0;
  for (const change of [...backup.changes].reverse()) {
    try {
      const didRestore = await db.runTransaction(async (transaction) => {
        const ref = projectionRef(db, change.collection, change.id);
        const snapshot = await transaction.get(ref);
        if (change.afterExists) {
          if (!snapshot.exists || !sameProjectionValue(snapshot.data(), fromBackupValue(change.after))) return false;
        } else if (snapshot.exists) return false;
        if (change.beforeExists) transaction.set(ref, fromBackupValue(change.before) as DocumentData);
        else transaction.delete(ref);
        return true;
      });
      didRestore ? restored++ : conflicts++;
    } catch { failed++; }
  }
  console.log(JSON.stringify({ mode: 'rollback', projectId, restored, conflicts, failed }, null, 2));
}

async function main() {
  const { projectId } = requireLocalEmulator();
  const firebaseConfig = JSON.parse(await readFile(path.resolve('firebase-applet-config.json'), 'utf8')) as {
    firestoreDatabaseId?: string;
  };
  const databaseId = firebaseConfig.firestoreDatabaseId?.trim();
  if (!databaseId) throw new Error('firebase-applet-config.json nema firestoreDatabaseId; migracija je zaustavljena.');
  const app = getApps()[0] || initializeApp({ projectId });
  const db = getFirestore(app, databaseId);
  if (rollbackPath) return runRollback(db, projectId, databaseId, rollbackPath);

  let query = db.collection('dailyAnalyses').where('access', '==', 'FREE').orderBy(FieldPath.documentId()).limit(limit);
  if (afterId) query = query.startAfter(db.collection('dailyAnalyses').doc(afterId));
  const sources = await query.get();
  const prepared: Array<{ id: string; sourceHash: string; plan: ReturnType<typeof planDailyFreeProjectionMigration> }> = [];
  const counts = { upToDate: 0, stale: 0, skipped: 0, conflicts: 0, failed: 0, plannedWrites: 0 };
  for (const sourceDoc of sources.docs) {
    try {
      const source = sourceDoc.data();
      const [publicDoc, approvedDoc] = await Promise.all([
        db.collection('freeDailyAnalyses').doc(sourceDoc.id).get(),
        db.collection('approvedFreeDailyAnalyses').doc(sourceDoc.id).get(),
      ]);
      const plan = planDailyFreeProjectionMigration({ id: sourceDoc.id, source,
        publicProjection: publicDoc.exists ? publicDoc.data() : undefined,
        approvedProjection: approvedDoc.exists ? approvedDoc.data() : undefined });
      prepared.push({ id: sourceDoc.id, sourceHash: fingerprint(source), plan });
      counts[plan.status === 'up-to-date' ? 'upToDate' : plan.status === 'stale' ? 'stale' : plan.status === 'skipped' ? 'skipped' : 'conflicts']++;
      counts.plannedWrites += plan.operations.length;
      if (plan.status !== 'up-to-date') console.log(JSON.stringify({ id: plan.id, status: plan.status, reason: plan.reason,
        operations: plan.operations.map((operation) => ({ collection: operation.collection, action: operation.action })) }));
    } catch (error) {
      counts.failed++;
      console.error(JSON.stringify({ id: sourceDoc.id, error: error instanceof Error ? error.message : 'Greška pri planiranju.' }));
    }
  }

  let nextCursor: string | null = null;
  if (sources.docs.length === limit) nextCursor = sources.docs.at(-1)?.id || null;
  let applied = 0, concurrentChanges = 0;
  let backupFile: string | null = null;
  if (applying) {
    const backupChanges: BackupChange[] = [];
    const applyPlans = prepared.filter(({ plan }) => plan.status === 'stale');
    for (const entry of applyPlans) {
      for (const operation of entry.plan.operations) backupChanges.push({ ...operation,
        ...(operation.before ? { before: toBackupValue(operation.before) as Record<string, unknown> } : {}),
        ...(operation.after ? { after: toBackupValue(operation.after) as Record<string, unknown> } : {}),
      });
    }
    if (backupChanges.length) {
      const directory = path.resolve('backups/daily-free-projections-emulator');
      await mkdir(directory, { recursive: true });
      backupFile = path.join(directory, `daily-free-projection-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      const migrationId = `daily-free-projections-emulator-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      const backup: MigrationBackup = { version: 2, projectId, databaseId, migrationId,
        createdAt: new Date().toISOString(), changes: backupChanges };
      await writeFile(backupFile, JSON.stringify(backup, null, 2), { flag: 'wx' });
    }
    for (const entry of applyPlans) {
      try {
        const changed = await db.runTransaction(async (transaction) => {
          const sourceRef = db.collection('dailyAnalyses').doc(entry.id);
          const publicRef = db.collection('freeDailyAnalyses').doc(entry.id);
          const approvedRef = db.collection('approvedFreeDailyAnalyses').doc(entry.id);
          const [source, publicDoc, approvedDoc] = await Promise.all([
            transaction.get(sourceRef), transaction.get(publicRef), transaction.get(approvedRef),
          ]);
          if (!source.exists || fingerprint(source.data() || {}) !== entry.sourceHash) return false;
          const freshPlan = planDailyFreeProjectionMigration({ id: entry.id, source: source.data() || {},
            publicProjection: publicDoc.exists ? publicDoc.data() : undefined,
            approvedProjection: approvedDoc.exists ? approvedDoc.data() : undefined });
          if (freshPlan.status !== 'stale' || !sameProjectionValue(freshPlan.operations, entry.plan.operations)) return false;
          for (const operation of freshPlan.operations) {
            const ref = projectionRef(db, operation.collection, operation.id);
            if (operation.action === 'set') transaction.set(ref, operation.after as DocumentData);
            else transaction.delete(ref);
          }
          return true;
        });
        changed ? applied += entry.plan.operations.length : concurrentChanges++;
      } catch { counts.failed++; }
    }
  }

  console.log(JSON.stringify({ mode: applying ? 'apply-emulator' : 'dry-run-emulator', projectId,
    scanned: sources.size, nextCursor, counts, appliedOperations: applied, concurrentChanges, backupFile }, null, 2));
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'Migracija nije uspela.'); process.exitCode = 1; });
