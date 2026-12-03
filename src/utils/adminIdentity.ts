const TRUSTED_ADMIN_EMAIL = 'nemanjazivkovic1605@gmail.com';

export const isTrustedAdminEmail = (email?: string | null) =>
  email?.trim().toLowerCase() === TRUSTED_ADMIN_EMAIL;

export type AdminProfile = { role?: unknown; status?: unknown; accountStatus?: unknown };

export const isBlockedAdminProfile = (profile?: AdminProfile | null) =>
  profile?.status === 'blocked' || profile?.accountStatus === 'blocked';

export const hasVerifiedAdminIdentity = (
  identity: { email?: string | null; emailVerified?: boolean },
  profile?: AdminProfile | null,
) => identity.emailVerified === true && !isBlockedAdminProfile(profile) &&
  (isTrustedAdminEmail(identity.email) || profile?.role === 'admin');
