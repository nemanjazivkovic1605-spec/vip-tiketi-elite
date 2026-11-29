import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let environment: RulesTestEnvironment | undefined;

test('Firestore emulator permits only intended public FREE content and enforces Safe Pick mode', {
  skip: !emulatorAvailable,
}, async () => {
  environment = await initializeTestEnvironment({
    projectId: process.env.GCLOUD_PROJECT || 'elite-tips-rules-test',
    firestore: { rules: await readFile('firestore.rules', 'utf8') },
  });

  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('publicSafePicks/safe-1').set({ type: 'safe_pick', isVip: false, locked: false });
    await db.doc('freeDailyAnalyses/free-1').set({ access: 'FREE', analysis: 'Public FREE analysis' });
    await db.doc('dailyAnalyses/vip-1').set({ access: 'VIP', vipAnalysis: 'Private analysis' });
  });

  const guestDb = environment.unauthenticatedContext().firestore();
  await environment.assertSucceeds(guestDb.doc('publicSafePicks/safe-1').get());
  await environment.assertSucceeds(guestDb.doc('freeDailyAnalyses/free-1').get());
  await environment.assertFails(guestDb.doc('dailyAnalyses/vip-1').get());

  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc('settings/site').set({ contactEmail: 'support@example.test' });
  });
  await environment.assertSucceeds(guestDb.doc('publicSafePicks/safe-1').get());

  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc('settings/site').set({ safePickAccess: 'LOCKED' });
  });
  await environment.assertFails(guestDb.doc('publicSafePicks/safe-1').get());

  const adminDb = environment.authenticatedContext('admin-user', {
    email: 'nemanjazivkovic1605@gmail.com',
    email_verified: true,
  }).firestore();
  await environment.assertSucceeds(adminDb.doc('publicSafePicks/safe-1').get());
});

after(async () => {
  await environment?.cleanup();
});
