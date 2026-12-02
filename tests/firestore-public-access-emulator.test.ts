import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  Timestamp, collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where, type Firestore,
} from 'firebase/firestore';

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
let environment: RulesTestEnvironment | undefined;
const date = '2026-11-30';

const clean = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
const freeProjection = (id: string, freeVisibility: 'PUBLIC_FULL' | 'PUBLIC_PICK', patch: Record<string, unknown> = {}) => clean({
  id, publicProjectionVersion: 1, sanitizedProjection: true, freeVisibility, freeSlot: freeVisibility === 'PUBLIC_FULL' ? 1 : 2,
  access: 'FREE', type: 'FREE', sport: 'football', status: 'ACTIVE', date, time: '20:00', kickoffTime: '20:00',
  league: 'Test league', homeTeam: 'Test home', awayTeam: 'Test away', prediction: '1X', odds: 1.45,
  sortOrder: 0, enabled: true, hidden: false, freeAnalysis: freeVisibility === 'PUBLIC_FULL' ? 'Public test analysis' : undefined,
  riskLevel: 'MEDIUM', homeFormPercent: undefined, awayFormPercent: undefined, averageTotal: undefined, h2hNote: undefined,
  badges: undefined, ...patch,
});
const approvedProjection = (id: string, freeVisibility: 'PUBLIC_PICK' | 'APPROVED' = 'APPROVED') => ({
  ...freeProjection(id, 'PUBLIC_PICK'), freeVisibility, analysisLocked: false,
  freeAnalysis: 'Approved isolated test analysis', analysis: 'Approved isolated test analysis', reasoning: 'Approved isolated test analysis',
});

test('Firestore rules enforce exact FREE projection access for all account classes and frontend queries', {
  skip: !emulatorAvailable,
}, async () => {
  environment = await initializeTestEnvironment({
    projectId: process.env.GCLOUD_PROJECT || 'elite-tips-rules-test',
    firestore: { rules: await readFile('firestore.rules', 'utf8') },
  });

  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'publicSafePicks/safe-1'), { type: 'safe_pick', isVip: false, locked: false });
    await setDoc(doc(db, 'freeDailyAnalyses/free-full'), freeProjection('free-full', 'PUBLIC_FULL'));
    await setDoc(doc(db, 'freeDailyAnalyses/free-pick'), freeProjection('free-pick', 'PUBLIC_PICK'));
    await setDoc(doc(db, 'freeDailyAnalyses/free-hidden'), freeProjection('free-hidden', 'PUBLIC_FULL', { hidden: true }));
    await setDoc(doc(db, 'freeDailyAnalyses/free-legacy'), { id: 'free-legacy', access: 'FREE', type: 'FREE', freeAnalysis: 'legacy without projection version' });
    await setDoc(doc(db, 'freeDailyAnalyses/free-vip-leak'), { ...freeProjection('free-vip-leak', 'PUBLIC_FULL'), sanitizedProjection: false, vipAnalysis: 'must not leak' });
    await setDoc(doc(db, 'dailyAnalyses/free-private'), { access: 'FREE', date, freeAnalysis: 'Approved only' });
    await setDoc(doc(db, 'approvedFreeDailyAnalyses/approved-pick'), approvedProjection('approved-pick', 'PUBLIC_PICK'));
    await setDoc(doc(db, 'approvedFreeDailyAnalyses/approved-slot'), approvedProjection('approved-slot', 'APPROVED'));
    await setDoc(doc(db, 'approvedFreeDailyAnalyses/approved-legacy'), { id: 'approved-legacy', access: 'FREE', analysis: 'legacy' });
    await setDoc(doc(db, 'approvedFreeDailyAnalyses/approved-vip-leak'), { ...approvedProjection('approved-vip-leak'), sanitizedProjection: false, vipAnalysis: 'must not leak' });
    await setDoc(doc(db, 'dailyAnalyses/vip-1'), { access: 'VIP', vipAnalysis: 'Private analysis' });

    const profiles: Record<string, Record<string, unknown>> = {
      'regular-user': { role: 'user', status: 'active', accountStatus: 'active', emailVerified: true, dailyTipsApproved: false },
      'approved-user': { role: 'user', status: 'active', accountStatus: 'active', emailVerified: true, dailyTipsApproved: true },
      'blocked-status': { role: 'user', status: 'blocked', accountStatus: 'active', emailVerified: true, dailyTipsApproved: true },
      'blocked-account': { role: 'user', status: 'active', accountStatus: 'blocked', emailVerified: true, dailyTipsApproved: true },
      'unverified-user': { role: 'user', status: 'active', accountStatus: 'active', emailVerified: false, dailyTipsApproved: true },
      'incomplete-user': { status: 'active', emailVerified: true, dailyTipsApproved: true },
      'vip-user': { role: 'user', status: 'active', accountStatus: 'active', emailVerified: true,
        vipApproved: true, vipAccess: true, membershipStatus: 'approved', vipExpiresAt: Timestamp.fromDate(new Date(Date.now() + 86_400_000)) },
      'blocked-vip': { role: 'user', status: 'blocked', accountStatus: 'active', emailVerified: true,
        vipApproved: true, vipAccess: true, membershipStatus: 'approved', vipExpiresAt: Timestamp.fromDate(new Date(Date.now() + 86_400_000)) },
    };
    for (const [uid, profile] of Object.entries(profiles)) await setDoc(doc(db, `users/${uid}`), profile);
  });

  const guestDb = environment.unauthenticatedContext().firestore();
  const context = (uid: string, email_verified = true) => environment!.authenticatedContext(uid, { email_verified }).firestore();
  const regularDb = context('regular-user');
  const approvedDb = context('approved-user');
  const blockedStatusDb = context('blocked-status');
  const blockedAccountDb = context('blocked-account');
  const unverifiedDb = context('unverified-user', false);
  const incompleteDb = context('incomplete-user');
  const noProfileDb = context('missing-profile');
  const vipDb = context('vip-user');
  const blockedVipDb = context('blocked-vip');

  await assertSucceeds(getDoc(doc(guestDb, 'publicSafePicks/safe-1')));
  await assertSucceeds(getDoc(doc(guestDb, 'freeDailyAnalyses/free-full')));
  await assertSucceeds(getDoc(doc(guestDb, 'freeDailyAnalyses/free-pick')));
  await assertFails(getDoc(doc(guestDb, 'freeDailyAnalyses/free-hidden')));
  await assertFails(getDoc(doc(guestDb, 'freeDailyAnalyses/free-legacy')));
  await assertFails(getDoc(doc(guestDb, 'freeDailyAnalyses/free-vip-leak')));
  await assertFails(getDoc(doc(guestDb, 'dailyAnalyses/free-private')));
  await assertFails(getDoc(doc(guestDb, 'approvedFreeDailyAnalyses/approved-slot')));
  await assertFails(getDoc(doc(guestDb, 'approvedFreeDailyAnalyses/approved-vip-leak')));

  const publicQuery = (db: Firestore) => query(collection(db, 'freeDailyAnalyses'),
    where('date', '==', date), where('publicProjectionVersion', '==', 1), where('sanitizedProjection', '==', true),
    where('freeVisibility', 'in', ['PUBLIC_FULL', 'PUBLIC_PICK']), where('access', '==', 'FREE'),
    where('type', '==', 'FREE'), where('enabled', '==', true), where('hidden', '==', false));
  const publicRows = await assertSucceeds(getDocs(publicQuery(guestDb)));
  assert.deepEqual(new Set(publicRows.docs.map((item) => item.id)), new Set(['free-full', 'free-pick']));
  await assertFails(getDocs(query(collection(guestDb, 'freeDailyAnalyses'), where('date', '==', date))));

  const approvedQuery = (db: Firestore) => query(collection(db, 'approvedFreeDailyAnalyses'),
    where('date', '==', date), where('access', '==', 'FREE'), where('publicProjectionVersion', '==', 1),
    where('sanitizedProjection', '==', true),
    where('freeVisibility', 'in', ['PUBLIC_PICK', 'APPROVED']), where('type', '==', 'FREE'),
    where('enabled', '==', true), where('hidden', '==', false));
  const approvedRows = await assertSucceeds(getDocs(approvedQuery(approvedDb)));
  assert.deepEqual(new Set(approvedRows.docs.map((item) => item.id)), new Set(['approved-pick', 'approved-slot']));
  for (const db of [guestDb, regularDb, blockedStatusDb, blockedAccountDb, unverifiedDb, incompleteDb, noProfileDb, blockedVipDb]) {
    await assertFails(getDocs(approvedQuery(db)));
  }
  await assertFails(getDoc(doc(regularDb, 'approvedFreeDailyAnalyses/approved-slot')));
  await assertFails(getDoc(doc(approvedDb, 'dailyAnalyses/free-private')));
  await assertFails(getDoc(doc(regularDb, 'dailyAnalyses/free-private')));
  await assertFails(getDoc(doc(guestDb, 'dailyAnalyses/vip-1')));
  await assertFails(getDoc(doc(regularDb, 'dailyAnalyses/vip-1')));
  await assertFails(getDoc(doc(blockedVipDb, 'dailyAnalyses/vip-1')));
  await assertSucceeds(getDoc(doc(vipDb, 'dailyAnalyses/vip-1')));
  await assertSucceeds(getDoc(doc(vipDb, 'dailyAnalyses/free-private')));
  await assertSucceeds(getDoc(doc(vipDb, 'approvedFreeDailyAnalyses/approved-slot')));
  await assertSucceeds(getDoc(doc(regularDb, 'publicSafePicks/safe-1')));

  await assertFails(updateDoc(doc(regularDb, 'users/regular-user'), { dailyTipsApproved: true }));
  await assertFails(updateDoc(doc(regularDb, 'users/regular-user'), { role: 'admin' }));
  await assertFails(setDoc(doc(regularDb, 'approvedFreeDailyAnalyses/fake'), approvedProjection('fake')));

  const adminDb = environment.authenticatedContext('admin-user', {
    email: 'nemanjazivkovic1605@gmail.com', email_verified: true,
  }).firestore();
  await assertSucceeds(getDoc(doc(adminDb, 'publicSafePicks/safe-1')));
  await assertSucceeds(getDoc(doc(adminDb, 'dailyAnalyses/vip-1')));
  await assertSucceeds(getDoc(doc(adminDb, 'approvedFreeDailyAnalyses/approved-slot')));
  await assertFails(setDoc(doc(adminDb, 'freeDailyAnalyses/admin-vip-leak'), {
    ...freeProjection('admin-vip-leak', 'PUBLIC_FULL'), vipAnalysis: 'must not leak',
  }));
  await assertSucceeds(updateDoc(doc(adminDb, 'users/regular-user'), { dailyTipsApproved: true }));
  await assertSucceeds(getDocs(approvedQuery(regularDb)));
  await assertSucceeds(updateDoc(doc(adminDb, 'users/regular-user'), { dailyTipsApproved: false }));
  await assertFails(getDocs(approvedQuery(regularDb)));
});

after(async () => { await environment?.cleanup(); });
