import type { IncomingMessage } from 'node:http';
import fallback from '../firebase-applet-config.json' with { type: 'json' };
import { readBearerToken } from './http/bearerToken.js';

import { hasVerifiedAdminIdentity, isTrustedAdminEmail } from '../src/utils/adminIdentity.js';

export async function readVerifiedAdminIdentity(authorization: string | undefined) {
  const token = readBearerToken(authorization);
  if (!token) return null;
  try {
    const webKey = process.env.VITE_FIREBASE_API_KEY || fallback.apiKey;
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(webKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: token }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    const user = (await response.json() as { users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }> }).users?.[0];
    if (!user?.localId || !user.email || user.emailVerified !== true) return null;
    const project = process.env.VITE_FIREBASE_PROJECT_ID || fallback.projectId;
    const database = process.env.FIRESTORE_DATABASE_ID || process.env.VITE_FIRESTORE_DATABASE_ID || fallback.firestoreDatabaseId;
    const profile = await fetch(`https://firestore.googleapis.com/v1/projects/${encodeURIComponent(project)}/databases/${encodeURIComponent(database)}/documents/users/${encodeURIComponent(user.localId)}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
    });
    // A verified owner can bootstrap a missing profile, but unknown lookup failures deny access.
    if (!profile.ok && !(profile.status === 404 && isTrustedAdminEmail(user.email))) return null;
    type ProfileFields = Record<'role' | 'status' | 'accountStatus', { stringValue?: string }>;
    const fields = profile.ok ? (await profile.json() as { fields?: Partial<ProfileFields> }).fields : undefined;
    const account = {
      role: fields?.role?.stringValue,
      status: fields?.status?.stringValue,
      accountStatus: fields?.accountStatus?.stringValue,
    };
    return hasVerifiedAdminIdentity(user, account)
      ? { uid: user.localId, email: user.email, emailVerified: true }
      : null;
  } catch { return null; }
}

export async function isAdminRequest(request: IncomingMessage) {
  const value = request.headers.authorization;
  return Boolean(await readVerifiedAdminIdentity(typeof value === 'string' ? value : undefined));
}

export function isCronRequest(request: IncomingMessage) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.authorization === `Bearer ${secret}`);
}
