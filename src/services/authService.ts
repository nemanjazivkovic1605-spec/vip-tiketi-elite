import { hasVerifiedAdminIdentity, isTrustedAdminEmail } from '../utils/adminIdentity';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import { FirebaseError } from 'firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type DocumentData,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { VIP_PACKAGES } from '../lib/demoData';
import { MembershipStatus, type AdminNotification, type User, type VipPackage } from '../types';
import { sendWelcomeEmail } from './welcomeEmailService';
import { resendEmailService } from './resendEmailService';
import { withTimeout } from '../utils/async';

const AUTH_REQUEST_TIMEOUT_MS = 12000;
const ADMIN_NOTIFICATION_READ_STORAGE_PREFIX = 'elite-admin-notification-reads';

export type RegisterPayload = {
  email: string;
  password: string;
  displayName?: string;
};

export type PlanId = 'free' | 'silver_7' | 'gold_30' | 'elite_90';

export const getFirebaseErrorDetails = (error: unknown) => {
  if (error instanceof FirebaseError) {
    const friendlyByCode: Record<string, string> = {
      'auth/email-already-in-use': 'Email adresa je već registrovana.',
      'auth/invalid-email': 'Email adresa nije validna.',
      'auth/invalid-credential': 'Neispravna email adresa ili lozinka. Ako nalog jos nije kreiran, prvo se registrujte.',
      'auth/user-not-found': 'Nalog sa ovom email adresom ne postoji. Prvo se registrujte.',
      'auth/wrong-password': 'Lozinka nije ispravna.',
      'auth/weak-password': 'Lozinka mora imati najmanje 6 karaktera.',
      'auth/too-many-requests': 'Previše pokušaja. Sačekajte nekoliko minuta ili resetujte lozinku.',
      'auth/operation-not-allowed': 'Email/Password provider nije uključen u Firebase Auth.',
      'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Firebase API key nije validan.',
      'auth/invalid-api-key': 'Firebase API key nije validan.',
      'auth/network-request-failed': 'Mrežna greška pri povezivanju sa Firebase Auth.',
      'auth/unauthorized-domain': 'Domen za email verifikaciju nije dodat u Firebase Authorized domains.',
      'auth/unauthorized-continue-uri': 'Domen za email verifikaciju nije dodat u Firebase Authorized domains.',
      'permission-denied': 'Firestore pravila su odbila upis korisničkog profila.',
    };

    return {
      code: error.code,
      message: friendlyByCode[error.code] || error.message,
      rawMessage: error.message,
    };
  }

  if (error instanceof Error) {
    return {
      code: 'unknown',
      message: error.message,
      rawMessage: error.message,
    };
  }

  return {
    code: 'unknown',
    message: String(error),
    rawMessage: String(error),
  };
};

const createDetailedError = (stage: string, error: unknown) => {
  const details = getFirebaseErrorDetails(error);
  const detailedError = new Error(`${stage}: ${details.message} (${details.code})`);
  detailedError.name = details.code;
  return detailedError;
};

const normalizeEmail = (email?: string | null) => (email || '').trim().toLowerCase();

type NotificationReadReceipt = { readAt: string; readBy: string | null };

const getNotificationReadStorageKey = () =>
  `${ADMIN_NOTIFICATION_READ_STORAGE_PREFIX}:${auth.currentUser?.uid || 'admin'}`;

const getStoredNotificationReadReceipts = (): Record<string, NotificationReadReceipt> => {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(window.localStorage.getItem(getNotificationReadStorageKey()) || '{}') as Record<string, NotificationReadReceipt>;
  } catch {
    return {};
  }
};

const storeNotificationReadReceipt = (notificationId: string, receipt: NotificationReadReceipt) => {
  if (typeof window === 'undefined') return;
  const receipts = getStoredNotificationReadReceipts();
  receipts[notificationId] = receipt;
  window.localStorage.setItem(getNotificationReadStorageKey(), JSON.stringify(receipts));
};

export { isTrustedAdminEmail };

export const getPlanById = (planId?: string | null): VipPackage =>
  VIP_PACKAGES.find((plan) => plan.id === planId) || VIP_PACKAGES.find((plan) => plan.id === 'free') || VIP_PACKAGES[0];

const ADMIN_PLAN_ID: PlanId = 'elite_90';

const toIsoString = (value: unknown): string | undefined => {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && 'toDate' in value && typeof (value as Timestamp).toDate === 'function') {
    return (value as Timestamp).toDate().toISOString();
  }
  return undefined;
};

const isFutureDate = (value?: string | null) => {
  if (!value) return false;
  const time = new Date(value).getTime();
  return Number.isFinite(time) && time > Date.now();
};

const getExpiryDate = (durationDays: number, fromDate = new Date()) => {
  const expiresAt = new Date(fromDate);
  expiresAt.setDate(expiresAt.getDate() + durationDays);
  return expiresAt;
};

const getVipExpiresAt = (data: DocumentData) =>
  toIsoString(data.vipExpiresAt) || toIsoString(data.vip_expires_at);

const mapAdminNotification = (notificationId: string, data: DocumentData): AdminNotification => {
  const localReceipt = getStoredNotificationReadReceipts()[notificationId];
  const read = data.read === true || data.isRead === true || Boolean(localReceipt);
  return {
    id: notificationId,
    type: data.type || 'new_user_registration',
    userEmail: data.userEmail || '',
    username: data.username || '',
    selectedPlan: data.selectedPlan || 'free',
    createdAt: toIsoString(data.createdAt) || new Date().toISOString(),
    read,
    isRead: read,
    readAt: toIsoString(data.readAt) || localReceipt?.readAt || null,
    readBy: data.readBy || localReceipt?.readBy || null,
  } as AdminNotification;
};

const isMembershipValue = (value: unknown): value is MembershipStatus =>
  typeof value === 'string' && Object.values(MembershipStatus).includes(value as MembershipStatus);

const getMembershipStatus = (data: DocumentData, isAdmin: boolean, vipExpiresAt?: string) => {
  const rawMembership = data.membershipStatus || (isMembershipValue(data.status) ? data.status : undefined) || MembershipStatus.FREE;

  if (!isAdmin && rawMembership === MembershipStatus.APPROVED && !isFutureDate(vipExpiresAt)) {
    return MembershipStatus.EXPIRED;
  }

  return rawMembership as MembershipStatus;
};

const mapUserDoc = (firebaseUser: FirebaseUser | null, data: DocumentData, uid: string, profileLoaded = true): User => {
  const email = normalizeEmail(data.email || firebaseUser?.email);
  const vipExpiresAt = getVipExpiresAt(data);
  const createdAt = toIsoString(data.createdAt) || new Date().toISOString();
  const isAdmin = profileLoaded && firebaseUser !== null && hasVerifiedAdminIdentity(firebaseUser, data);
  // Admin listings may display the stored role without turning a listed record into an authorized session.
  const role = isAdmin || (firebaseUser === null && data.role === 'admin') ? 'admin' : 'user';
  const accountStatus = data.status === 'blocked' || data.accountStatus === 'blocked' ? 'blocked' : 'active';
  const hasStoredAdminIdentity = data.role === 'admin' || data.isAdmin === true || isTrustedAdminEmail(firebaseUser?.email);
  const emailVerified = firebaseUser?.emailVerified === true ||
    ((!hasStoredAdminIdentity || firebaseUser === null) && (data.emailVerified === true || data.verified === true));
  const rawMembership = getMembershipStatus(data, isAdmin, vipExpiresAt);
  const hasActiveVipEntitlement = accountStatus === 'active'
    && (data.vipApproved === true || data.vipAccess === true)
    && rawMembership === MembershipStatus.APPROVED
    && isFutureDate(vipExpiresAt);
  const hasActiveVip = emailVerified && hasActiveVipEntitlement;
  const computedStatus = accountStatus === 'blocked'
    ? MembershipStatus.BLOCKED
    : isAdmin || hasActiveVip
      ? MembershipStatus.APPROVED
      : rawMembership === MembershipStatus.PENDING
        ? MembershipStatus.PENDING
      : emailVerified
        ? MembershipStatus.FREE
        : rawMembership;
  const vipApproved = isAdmin || hasActiveVipEntitlement;
  const vipAccess = isAdmin || hasActiveVip;

  return {
    id: uid,
    uid,
    email,
    displayName: data.displayName || firebaseUser?.displayName || email.split('@')[0],
    emailVerified,
    verified: emailVerified,
    membershipStatus: computedStatus as MembershipStatus,
    status: accountStatus,
    accountStatus,
    role,
    isAdmin,
    registeredAt: createdAt.split('T')[0],
    selectedPlan: data.selectedPlan || data.plan || 'free',
    plan: data.plan || data.selectedPlan || 'free',
    planName: data.planName,
    planDurationDays: data.planDurationDays,
    membershipExpDate: vipExpiresAt?.split('T')[0],
    vipAccess,
    vipApproved,
    vipStatus: data.vipStatus || (isAdmin || hasActiveVip ? 'approved' : accountStatus === 'blocked' ? 'blocked' : 'inactive'),
    approved: isAdmin || data.approved === true || hasActiveVip,
    vipExpiresAt: vipExpiresAt || null,
    vip_expires_at: vipExpiresAt || null,
    approvedAt: toIsoString(data.approvedAt) || null,
    approvedBy: data.approvedBy || null,
    adminNote: data.adminNote || '',
  };
};

const getFreePlanPayload = () => {
  const freePlan = getPlanById('free');
  return {
    membershipStatus: MembershipStatus.FREE,
    plan: freePlan.id,
    planName: freePlan.name,
    planDurationDays: freePlan.durationDays,
    vipAccess: false,
    vipApproved: false,
    vipStatus: 'inactive',
    approved: false,
    vipExpiresAt: null,
    vip_expires_at: null,
  };
};

const initialUserPayload = (firebaseUser: FirebaseUser, displayName?: string) => {
  const email = normalizeEmail(firebaseUser.email);
  const isAdmin = hasVerifiedAdminIdentity(firebaseUser);
  const plan = getPlanById(isAdmin ? ADMIN_PLAN_ID : 'free');
  return {
    uid: firebaseUser.uid, email, displayName: displayName?.trim() || firebaseUser.displayName || email.split('@')[0],
    selectedPlan: plan.id, planName: plan.name, planDurationDays: plan.durationDays,
    role: isAdmin ? 'admin' : 'user', isAdmin, status: 'active', accountStatus: 'active',
    membershipStatus: isAdmin ? MembershipStatus.APPROVED : MembershipStatus.FREE,
    plan: plan.id, vipAccess: isAdmin, vipApproved: isAdmin, vipStatus: isAdmin ? 'approved' : 'inactive',
    approved: isAdmin, emailVerified: firebaseUser.emailVerified,
    vipExpiresAt: isAdmin ? getExpiryDate(3650) : null, vip_expires_at: isAdmin ? getExpiryDate(3650) : null,
    approvedAt: isAdmin ? serverTimestamp() : null, approvedBy: isAdmin ? email : null,
    adminNote: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  };
};

const createUserProfile = async (firebaseUser: FirebaseUser, displayName?: string) => {
  const payload = initialUserPayload(firebaseUser, displayName);
  const reference = doc(db, 'users', firebaseUser.uid);
  const notification = doc(db, 'adminNotifications', `registration_${firebaseUser.uid}`);
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(reference);
    if (existing.exists()) return;
    transaction.set(reference, payload);
    transaction.set(notification, {
      type: 'new_user_registration', userEmail: payload.email, username: payload.displayName,
      selectedPlan: payload.selectedPlan, createdAt: serverTimestamp(),
      read: false, isRead: false, readAt: null, readBy: null,
    });
  });
  return payload;
};

const ensureUserDocument = async (firebaseUser: FirebaseUser): Promise<User> => {
  const userRef = doc(db, 'users', firebaseUser.uid);
  const snapshot = await getDoc(userRef);
  if (!snapshot.exists()) {
    // Recovery is called only by an explicit login/refresh action, never by a page read.
    await createUserProfile(firebaseUser);
    const recovered = await getDoc(userRef);
    return mapUserDoc(firebaseUser, recovered.data() || {}, firebaseUser.uid,
      !recovered.metadata.fromCache && !recovered.metadata.hasPendingWrites);
  }
  return mapUserDoc(firebaseUser, snapshot.data() || {}, firebaseUser.uid,
    !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites);
};

let hydratingUserId = '';
let hydratingUserPromise: Promise<User> | null = null;

const hydrateUserDocument = (firebaseUser: FirebaseUser) => {
  if (hydratingUserPromise && hydratingUserId === firebaseUser.uid) {
    return hydratingUserPromise;
  }

  hydratingUserId = firebaseUser.uid;
  hydratingUserPromise = ensureUserDocument(firebaseUser).finally(() => {
    if (hydratingUserId === firebaseUser.uid) {
      hydratingUserId = '';
      hydratingUserPromise = null;
    }
  });
  return hydratingUserPromise;
};

type UserStateListener = (user: User | null, profilePending: boolean) => void;
const userSubscribers = new Set<UserStateListener>();
let stopAuthListener: (() => void) | undefined;
let stopProfileListener: (() => void) | undefined;
let profileTimeout: ReturnType<typeof setTimeout> | undefined;
let currentUserState: User | null | undefined;
let currentProfilePending = false;

const clearProfileTimeout = () => {
  if (profileTimeout !== undefined) clearTimeout(profileTimeout);
  profileTimeout = undefined;
};

const emitUser = (user: User | null, profilePending = false) => {
  currentUserState = user;
  currentProfilePending = profilePending;
  userSubscribers.forEach((subscriber) => subscriber(user, profilePending));
};

export const authService = {
  onUserChanged: (callback: UserStateListener) => {
    userSubscribers.add(callback);
    if (currentUserState !== undefined) callback(currentUserState, currentProfilePending);
    if (!stopAuthListener) stopAuthListener = onAuthStateChanged(auth, (firebaseUser) => {
      stopProfileListener?.();
      stopProfileListener = undefined;
      clearProfileTimeout();
      if (!firebaseUser) {
        emitUser(null);
        return;
      }

      // Wait for an authoritative profile before resolving admin route access. Do not grant admin
      // from the pending/cache-only session, and fail closed rather than loading indefinitely.
      const pendingUser = mapUserDoc(firebaseUser, {}, firebaseUser.uid, false);
      const isSameSession = () => auth.currentUser?.uid === firebaseUser.uid;
      emitUser(pendingUser, true);
      profileTimeout = setTimeout(() => {
        if (isSameSession()) emitUser(pendingUser);
      }, AUTH_REQUEST_TIMEOUT_MS);
      stopProfileListener = onSnapshot(doc(db, 'users', firebaseUser.uid), { includeMetadataChanges: true }, (snapshot) => {
        if (!isSameSession() || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        clearProfileTimeout();
        emitUser(mapUserDoc(firebaseUser, snapshot.data() || {}, firebaseUser.uid));
      }, (error) => {
        if (!isSameSession()) return;
        clearProfileTimeout();
        console.error('Firebase user profile error:', error);
        emitUser(pendingUser);
      });
    });
    return () => {
      userSubscribers.delete(callback);
      if (!userSubscribers.size) {
        stopAuthListener?.();
        stopProfileListener?.();
        clearProfileTimeout();
        stopAuthListener = stopProfileListener = undefined;
        currentUserState = undefined;
        currentProfilePending = false;
      }
    };
  },

  login: async (email: string, password: string): Promise<User> => {
    const credential = await withTimeout(
      signInWithEmailAndPassword(auth, email.trim(), password),
      'Prijava traje predugo. Proverite internet vezu i pokušajte ponovo.',
      AUTH_REQUEST_TIMEOUT_MS,
    );
    return withTimeout(hydrateUserDocument(credential.user), 'Nalog je prijavljen, ali profil nije dostupan. Pokusajte ponovo.', AUTH_REQUEST_TIMEOUT_MS);
  },

  register: async ({ email, password, displayName }: RegisterPayload): Promise<User> => {
    let credential;

    try {
      credential = await withTimeout(
        createUserWithEmailAndPassword(auth, email.trim(), password),
        'Registracija traje predugo. Proverite internet vezu i pokušajte ponovo.',
        AUTH_REQUEST_TIMEOUT_MS,
      );
    } catch (error) {
      throw createDetailedError('Firebase Auth registracija nije uspela', error);
    }

    try {
      if (displayName?.trim()) {
        await updateProfile(credential.user, { displayName: displayName.trim() });
      }
    } catch (error) {
      console.error('Firebase profile update error:', getFirebaseErrorDetails(error));
    }

    const normalizedEmail = normalizeEmail(credential.user.email);
    const isAdmin = hasVerifiedAdminIdentity(credential.user);
    const activePlan = getPlanById(isAdmin ? ADMIN_PLAN_ID : 'free');
    let payload;
    try {
      payload = await withTimeout(createUserProfile(credential.user, displayName), 'Nalog je kreiran, ali cuvanje profila nije zavrseno. Prijavite se ponovo da oporavite profil.', AUTH_REQUEST_TIMEOUT_MS);
    } catch (error) {
      throw createDetailedError('Cuvanje korisnickog profila nije uspelo', error);
    }

    try {
      if (!isAdmin && !credential.user.emailVerified && credential.user.email) {
        const token = await credential.user.getIdToken();
        await withTimeout(
          resendEmailService.sendVerificationEmail(credential.user.email, token),
          'Slanje verifikacionog emaila traje predugo. Pokušajte ponovo sa stranice za potvrdu emaila.',
          AUTH_REQUEST_TIMEOUT_MS,
        );
      }
    } catch (error) {
      throw createDetailedError('Slanje verifikacionog emaila nije uspelo', error);
    }

    credential.user.getIdToken()
      .then((authToken) => sendWelcomeEmail({
        email: normalizedEmail,
        name: payload.displayName,
        planName: activePlan.name,
        authToken,
      }))
      .catch((error) => {
        console.error('Welcome email failed:', getFirebaseErrorDetails(error));
      });

    return mapUserDoc(credential.user, payload, credential.user.uid);
  },

  logout: () => signOut(auth),

  resendVerificationEmail: async () => {
    if (!auth.currentUser?.email) {
      throw new Error('Morate biti prijavljeni da biste poslali verifikacioni email.');
    }

    try {
      await reload(auth.currentUser);
      const token = await auth.currentUser.getIdToken(true);
      if (!auth.currentUser.emailVerified) {
        await resendEmailService.sendVerificationEmail(auth.currentUser.email, token);
      }
    } catch (error) {
      throw createDetailedError('Slanje verifikacionog emaila nije uspelo', error);
    }
  },

  refreshCurrentUser: async (): Promise<User | null> => {
    if (!auth.currentUser) return null;
    await withTimeout(
      reload(auth.currentUser),
      'Provera email statusa traje predugo. Pokušajte ponovo.',
      AUTH_REQUEST_TIMEOUT_MS,
    );
    await auth.currentUser.getIdToken(true);
    const refreshedUser = await withTimeout(hydrateUserDocument(auth.currentUser), 'Profil trenutno nije dostupan. Pokusajte ponovo.', AUTH_REQUEST_TIMEOUT_MS);
    emitUser(refreshedUser);
    return refreshedUser;
  },

  resetPassword: async (email: string) => {
    try {
      await resendEmailService.sendPasswordResetEmail(email.trim());
    } catch (error) {
      throw createDetailedError('Reset lozinke nije uspeo', error);
    }
  },

  getUsers: async (): Promise<User[]> => {
    const snapshot = await getDocs(collection(db, 'users'));
    return snapshot.docs
      .map((userDoc) => mapUserDoc(null, userDoc.data(), userDoc.id))
      .sort((a, b) => (b.registeredAt || '').localeCompare(a.registeredAt || ''));
  },

  requestVipPlan: async (user: User, planId: Exclude<PlanId, 'free'>) => {
    const plan = getPlanById(planId);
    if (plan.id === 'free') {
      throw new Error('Izaberite VIP paket.');
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'users', user.id), {
      selectedPlan: plan.id,
      planName: plan.name,
      planDurationDays: plan.durationDays,
      membershipStatus: MembershipStatus.PENDING,
      plan: 'free',
      vipAccess: false,
      vipApproved: false,
      vipStatus: 'pending',
      approved: false,
      vipExpiresAt: null,
      vip_expires_at: null,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'adminNotifications', `vip_${user.id}_${plan.id}`), {
      type: 'vip_plan_request',
      userEmail: user.email,
      username: user.displayName || user.email,
      selectedPlan: plan.id,
      createdAt: serverTimestamp(),
      read: false,
      isRead: false,
      readAt: null,
      readBy: null,
    });
    await batch.commit();
  },

  activatePlan: async (user: User, planId: PlanId, adminEmail?: string | null) => {
    const plan = getPlanById(planId);
    await updateDoc(doc(db, 'users', user.id), {
      membershipStatus: MembershipStatus.APPROVED,
      plan: plan.id,
      selectedPlan: plan.id,
      planName: plan.name,
      planDurationDays: plan.durationDays,
      status: 'active',
      vipAccess: true,
      vipApproved: true,
      vipStatus: 'approved',
      approved: true,
      vipExpiresAt: getExpiryDate(plan.durationDays),
      vip_expires_at: getExpiryDate(plan.durationDays),
      approvedAt: serverTimestamp(),
      approvedBy: adminEmail || auth.currentUser?.email || null,
      updatedAt: serverTimestamp(),
    });
  },

  approveUser: async (user: User, adminEmail?: string | null) => {
    const planId = (user.selectedPlan && user.selectedPlan !== 'free' ? user.selectedPlan : 'gold_30') as PlanId;
    await authService.activatePlan(user, planId, adminEmail);
  },

  verifyUser: async (user: User) => {
    const hasActiveVip = user.membershipStatus === MembershipStatus.APPROVED && isFutureDate(user.vipExpiresAt || user.vip_expires_at);
    await updateDoc(doc(db, 'users', user.id), {
      emailVerified: true,
      verified: true,
      status: 'active',
      accountStatus: 'active',
      ...(hasActiveVip ? {} : getFreePlanPayload()),
      updatedAt: serverTimestamp(),
    });
  },

  setFreeUser: async (user: User) => {
    await updateDoc(doc(db, 'users', user.id), {
      status: 'active',
      accountStatus: 'active',
      ...getFreePlanPayload(),
      updatedAt: serverTimestamp(),
    });
  },

  rejectUser: async (userId: string) => {
    await updateDoc(doc(db, 'users', userId), {
      membershipStatus: MembershipStatus.REMOVED,
      plan: 'free',
      selectedPlan: 'free',
      vipAccess: false,
      vipApproved: false,
      vipStatus: 'removed',
      approved: false,
      vipExpiresAt: null,
      vip_expires_at: null,
      updatedAt: serverTimestamp(),
    });
  },

  extendUser: async (user: User, days?: number) => {
    const duration = days || user.planDurationDays || getPlanById(user.selectedPlan).durationDays || 7;
    const base = user.vip_expires_at && isFutureDate(user.vip_expires_at)
      ? new Date(user.vip_expires_at)
      : new Date();

    await updateDoc(doc(db, 'users', user.id), {
      membershipStatus: MembershipStatus.APPROVED,
      status: 'active',
      vipAccess: true,
      vipApproved: true,
      vipStatus: 'approved',
      approved: true,
      vipExpiresAt: getExpiryDate(duration, base),
      vip_expires_at: getExpiryDate(duration, base),
      updatedAt: serverTimestamp(),
    });
  },

  removeVip: async (userId: string) => {
    await updateDoc(doc(db, 'users', userId), {
      status: 'active',
      accountStatus: 'active',
      membershipStatus: MembershipStatus.REMOVED,
      plan: 'free',
      selectedPlan: 'free',
      vipAccess: false,
      vipApproved: false,
      vipStatus: 'removed',
      approved: false,
      vipExpiresAt: null,
      vip_expires_at: null,
      updatedAt: serverTimestamp(),
    });
  },

  blockUser: async (userId: string) => {
    await updateDoc(doc(db, 'users', userId), {
      status: 'blocked',
      accountStatus: 'blocked',
      membershipStatus: MembershipStatus.BLOCKED,
      vipAccess: false,
      vipApproved: false,
      vipStatus: 'blocked',
      approved: false,
      updatedAt: serverTimestamp(),
    });
  },

  unblockUser: async (userId: string) => {
    await updateDoc(doc(db, 'users', userId), {
      status: 'active',
      accountStatus: 'active',
      membershipStatus: MembershipStatus.FREE,
      plan: 'free',
      selectedPlan: 'free',
      vipAccess: false,
      vipApproved: false,
      vipStatus: 'inactive',
      approved: false,
      vipExpiresAt: null,
      vip_expires_at: null,
      updatedAt: serverTimestamp(),
    });
  },

  updateAdminNote: async (userId: string, adminNote: string) => {
    await updateDoc(doc(db, 'users', userId), {
      adminNote,
      updatedAt: serverTimestamp(),
    });
  },

  getAdminNotifications: async (): Promise<AdminNotification[]> => {
    const snapshot = await getDocs(collection(db, 'adminNotifications'));
    return snapshot.docs
      .map((notificationDoc) => mapAdminNotification(notificationDoc.id, notificationDoc.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  subscribeAdminNotifications: (callback: (notifications: AdminNotification[]) => void) => {
    return onSnapshot(collection(db, 'adminNotifications'), (snapshot) => {
      callback(snapshot.docs
        .map((notificationDoc) => mapAdminNotification(notificationDoc.id, notificationDoc.data()))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    });
  },

  markNotificationRead: async (notificationId: string) => {
    const readBy = auth.currentUser?.uid || null;
    const readAt = new Date().toISOString();
    storeNotificationReadReceipt(notificationId, { readAt, readBy });
    try {
      await updateDoc(doc(db, 'adminNotifications', notificationId), {
        read: true,
        isRead: true,
        readAt: serverTimestamp(),
        readBy,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      console.warn('Notification read status is stored locally until Firestore update is available.', error);
    }
  },

  deleteUser: async (user: User) => {
    if (isTrustedAdminEmail(user.email)) return;
    await deleteDoc(doc(db, 'users', user.id));
  },
};
