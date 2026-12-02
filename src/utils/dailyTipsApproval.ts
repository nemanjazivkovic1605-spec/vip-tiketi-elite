export type DailyTipsApprovalErrorCode =
  | 'DAILY_TIPS_USER_NOT_FOUND'
  | 'DAILY_TIPS_ADMIN_TARGET'
  | 'DAILY_TIPS_USER_BLOCKED'
  | 'DAILY_TIPS_USER_UNVERIFIED'
  | 'DAILY_TIPS_USER_INVALID'
  | 'DAILY_TIPS_ALREADY_IN_STATE';

export type DailyTipsApprovalProfile = {
  role?: unknown;
  isAdmin?: unknown;
  status?: unknown;
  accountStatus?: unknown;
  emailVerified?: unknown;
  dailyTipsApproved?: unknown;
};

export class DailyTipsApprovalError extends Error {
  constructor(public code: DailyTipsApprovalErrorCode) {
    super(code);
    this.name = 'DailyTipsApprovalError';
  }
}

export function validateDailyTipsApprovalChange(
  profile: DailyTipsApprovalProfile | undefined,
  approved: boolean,
): void {
  if (!profile) throw new DailyTipsApprovalError('DAILY_TIPS_USER_NOT_FOUND');
  if (profile.role === 'admin' || profile.isAdmin === true) throw new DailyTipsApprovalError('DAILY_TIPS_ADMIN_TARGET');
  if (profile.status === 'blocked' || profile.accountStatus === 'blocked') {
    throw new DailyTipsApprovalError('DAILY_TIPS_USER_BLOCKED');
  }
  if (profile.role !== 'user' || profile.emailVerified !== true) {
    throw new DailyTipsApprovalError(profile.emailVerified === true ? 'DAILY_TIPS_USER_INVALID' : 'DAILY_TIPS_USER_UNVERIFIED');
  }
  if (profile.dailyTipsApproved === approved) throw new DailyTipsApprovalError('DAILY_TIPS_ALREADY_IN_STATE');
}

export const dailyTipsApprovalMessage = (code: unknown, approved: boolean) => {
  switch (code) {
    case 'DAILY_TIPS_USER_NOT_FOUND': return 'Korisnički nalog nije pronađen.';
    case 'DAILY_TIPS_ADMIN_TARGET': return 'Admin nalogu nije moguće menjati FREE analize pristup.';
    case 'DAILY_TIPS_USER_BLOCKED': return 'Blokiranom korisniku nije moguće menjati FREE analize pristup.';
    case 'DAILY_TIPS_USER_UNVERIFIED': return 'Korisnik nije verifikovan.';
    case 'DAILY_TIPS_USER_INVALID': return 'Korisnički profil nije validan za ovu izmenu.';
    case 'DAILY_TIPS_ALREADY_IN_STATE': return approved ? 'Korisnik već ima odobren pristup.' : 'Korisnik već nema odobren pristup.';
    default: return 'Izmena FREE analize pristupa nije uspela. Proverite dozvole i pokušajte ponovo.';
  }
};
