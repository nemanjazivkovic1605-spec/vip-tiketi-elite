import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp } from 'firebase/firestore';

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let environment: RulesTestEnvironment | undefined;

test('Firestore emulator permits public FREE and Safe Pick projections but protects VIP analysis', {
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
    await db.doc('users/regular-user').set({ role: 'user', status: 'active', emailVerified: true });
    await db.doc('users/unverified-role-admin').set({ role: 'admin', status: 'active' });
    await db.doc('users/vip-user').set({ role: 'user', status: 'active', emailVerified: true,
      vipApproved: true, vipAccess: true, membershipStatus: 'approved', vipExpiresAt: Timestamp.fromDate(new Date(Date.now() + 86_400_000)) });
  });

  const guestDb = environment.unauthenticatedContext().firestore();
  const regularDb = environment.authenticatedContext('regular-user', { email_verified: true }).firestore();
  const vipDb = environment.authenticatedContext('vip-user', { email_verified: true }).firestore();
  await assertSucceeds(guestDb.doc('publicSafePicks/safe-1').get());
  await assertSucceeds(guestDb.doc('freeDailyAnalyses/free-1').get());
  await assertFails(guestDb.doc('dailyAnalyses/vip-1').get());
  await assertSucceeds(regularDb.doc('publicSafePicks/safe-1').get());
  await assertFails(regularDb.doc('dailyAnalyses/vip-1').get());

  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc('settings/site').set({ contactEmail: 'support@example.test' });
  });
  await assertSucceeds(guestDb.doc('publicSafePicks/safe-1').get());

  await environment.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc('settings/site').set({ safePickAccess: 'LOCKED' });
  });
  await assertSucceeds(guestDb.doc('publicSafePicks/safe-1').get());
  await assertSucceeds(regularDb.doc('publicSafePicks/safe-1').get());
  await assertSucceeds(vipDb.doc('publicSafePicks/safe-1').get());
  await assertSucceeds(vipDb.doc('dailyAnalyses/vip-1').get());

  const unverifiedTrustedEmailDb = environment.authenticatedContext('unverified-email-admin', {
    email: 'nemanjazivkovic1605@gmail.com',
    email_verified: false,
  }).firestore();
  await assertFails(unverifiedTrustedEmailDb.doc('settings/unverified-email-write').set({ changed: true }));

  const unverifiedRoleDb = environment.authenticatedContext('unverified-role-admin', {
    email: 'ordinary@example.test',
    email_verified: false,
  }).firestore();
  await assertFails(unverifiedRoleDb.doc('settings/unverified-role-write').set({ changed: true }));

  const adminDb = environment.authenticatedContext('admin-user', {
    email: 'nemanjazivkovic1605@gmail.com',
    email_verified: true,
  }).firestore();
  await assertSucceeds(adminDb.doc('publicSafePicks/safe-1').get());
  await assertSucceeds(adminDb.doc('dailyAnalyses/vip-1').get());
  await assertSucceeds(adminDb.doc('settings/verified-admin-write').set({ changed: true }));
});

after(async () => {
  await environment?.cleanup();
});
