import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, doc } from 'firebase/firestore';
import { writeTicketWithPublicStats } from '../src/services/firestore/publicStatsWrite';
import { TicketStatus, TipPublicationStatus, type Tip } from '../src/types';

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

  const adminDb = environment.authenticatedContext('admin-user', {
    email: 'nemanjazivkovic1605@gmail.com',
    email_verified: true,
  }).firestore();
  await assertSucceeds(adminDb.doc('publicSafePicks/safe-1').get());

  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc('admins/test-registry-entry').set({ label: 'Administrator registry test fixture' });
    await db.doc('users/role-admin').set({ role: 'admin', status: 'active' });
    await db.doc('users/role-blocked').set({ role: 'admin', status: 'active', accountStatus: 'blocked' });
  });
  const registryEntry = 'admins/test-registry-entry';
  const roleDb = environment.authenticatedContext('role-admin', { email_verified: true }).firestore();
  const blockedDb = environment.authenticatedContext('role-blocked', { email_verified: true }).firestore();
  await assertSucceeds(adminDb.doc(registryEntry).get());
  await assertSucceeds(roleDb.doc(registryEntry).get());
  await assertFails(regularDb.doc(registryEntry).get());
  await assertFails(blockedDb.doc(registryEntry).get());

  const writeDb = adminDb as unknown as import('firebase/firestore').Firestore;
  const ticketId = 'atomic-vip-publication';
  const draft = { publicationStatus: 'DRAFT', isVip: true, analysis: 'Private VIP detail' };
  await assertSucceeds(adminDb.doc(`tickets/${ticketId}`).set(draft));
  const privateTicket = { ...draft, publicationStatus: 'PUBLISHED' };
  const publicTicket = { publicationStatus: 'PUBLISHED', isVip: true, locked: true, analysis: '' };
  const publish = (stats: Tip | null) => writeTicketWithPublicStats(writeDb, ticketId, stats, transaction => {
    transaction.set(doc(writeDb, `tickets/${ticketId}`), privateTicket);
    transaction.set(doc(writeDb, `publicTickets/${ticketId}`), publicTicket);
  });
  const rejectedStats = {
    id: ticketId, publicationStatus: TipPublicationStatus.PUBLISHED, status: TicketStatus.PENDING,
    locked: false, analysis: '',
  } as Tip;
  await assertFails(publish(rejectedStats));
  assert.equal((await adminDb.doc(`tickets/${ticketId}`).get()).data()?.publicationStatus, 'DRAFT');
  assert.equal((await guestDb.doc(`publicTickets/${ticketId}`).get()).exists, false);
  await assertSucceeds(publish(null));
  assert.equal((await guestDb.doc(`publicTickets/${ticketId}`).get()).data()?.locked, true);
  assert.equal((await guestDb.doc(`publicTickets/${ticketId}`).get()).data()?.analysis, '');
  await assertFails(guestDb.doc(`tickets/${ticketId}`).get());
  await assertFails(regularDb.doc(`tickets/${ticketId}`).get());
  assert.equal((await vipDb.doc(`tickets/${ticketId}`).get()).data()?.analysis, 'Private VIP detail');
});

after(async () => {
  await environment?.cleanup();
});
