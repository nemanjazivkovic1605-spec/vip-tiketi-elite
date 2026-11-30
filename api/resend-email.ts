import type { IncomingMessage, ServerResponse } from 'node:http';
import { Resend } from 'resend';
import { initializeApp, cert, type App } from 'firebase-admin/app';
import { getAuth as getAdminAuth, type Auth as AdminAuth } from 'firebase-admin/auth';
import { sendCheckedEmail, escapeEmailHtml } from '../server/emailDelivery.js';
import { readBearerToken } from '../server/http/bearerToken.js';

const getEnvValue = (key: string, fallback = '') =>
  typeof process.env[key] === 'string' && process.env[key]?.trim()
    ? process.env[key]!.trim()
    : fallback;

const PRODUCTION_APP_URL = 'https://eliteviptips.com';
const IS_PRODUCTION = getEnvValue('VERCEL_ENV') === 'production';
const APP_URL = (IS_PRODUCTION ? PRODUCTION_APP_URL : getEnvValue('APP_URL', PRODUCTION_APP_URL)).replace(/\/+$/, '');
const AUTH_ACTION_URL = IS_PRODUCTION
  ? `${PRODUCTION_APP_URL}/auth-action`
  : getEnvValue('AUTH_ACTION_URL', `${APP_URL}/auth-action`);
const LOGIN_URL = `${APP_URL}/login`;
const RESEND_API_KEY = getEnvValue('RESEND_API_KEY');
const RESEND_FROM_EMAIL = 'Elite VIP Tips <support@eliteviptips.com>';
const RESEND_CONTACT_TO_EMAIL = getEnvValue('RESEND_CONTACT_TO_EMAIL', 'nemanjazivkovic1605@gmail.com');
const RESEND_TEMPLATE_WELCOME_ID = getEnvValue('RESEND_TEMPLATE_WELCOME_ID');
const RESEND_TEMPLATE_CONTACT_ID = getEnvValue('RESEND_TEMPLATE_CONTACT_ID');
const FIREBASE_SERVICE_ACCOUNT_KEY = getEnvValue('FIREBASE_SERVICE_ACCOUNT_KEY');

const parseJson = (value: string) => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

let adminApp: App | null = null;
let adminAuth: AdminAuth | null = null;

const initAdminSdk = () => {
  if (adminApp && adminAuth) return { adminApp, adminAuth };

  if (!FIREBASE_SERVICE_ACCOUNT_KEY) {
    throw new Error('Missing FIREBASE_SERVICE_ACCOUNT_KEY environment variable.');
  }

  const serviceAccount = parseJson(FIREBASE_SERVICE_ACCOUNT_KEY);
  if (!serviceAccount || typeof serviceAccount !== 'object') {
    throw new Error('Invalid FIREBASE_SERVICE_ACCOUNT_KEY JSON.');
  }

  adminApp = initializeApp({ credential: cert(serviceAccount as any) });
  adminAuth = getAdminAuth(adminApp);
  return { adminApp, adminAuth };
};

const resend = () => {
  if (!RESEND_API_KEY) {
    throw new Error('Missing RESEND_API_KEY environment variable.');
  }
  return new Resend(RESEND_API_KEY);
};

const sendJson = (response: ServerResponse, status: number, data: unknown) => {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(data));
};

class RequestBodyError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const MAX_EMAIL_REQUEST_BYTES = 16 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const readBody = async (request: IncomingMessage) => {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const value = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    bytes += value.byteLength;
    if (bytes > MAX_EMAIL_REQUEST_BYTES) throw new RequestBodyError('Zahtev je prevelik.', 413);
    chunks.push(value);
  }
  if (chunks.length === 0) return {};
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestBodyError('Neispravan zahtev.', 400);
  return body as Record<string, unknown>;
};

const verifyIdToken = async (authorization?: string) => {
  const token = readBearerToken(authorization);
  if (!token) return null;
  const { adminAuth: auth } = initAdminSdk();
  if (!auth) return null;
  try {
    return await auth.verifyIdToken(token);
  } catch {
    return null;
  }
};

const buildActionCodeSettings = () => ({
  url: LOGIN_URL,
  handleCodeInApp: false,
});

const buildAppActionLink = (firebaseActionLink: string) => {
  const firebaseUrl = new URL(firebaseActionLink);
  const appUrl = new URL(AUTH_ACTION_URL);
  firebaseUrl.searchParams.forEach((value, key) => appUrl.searchParams.set(key, value));
  if (!appUrl.searchParams.has('continueUrl')) {
    appUrl.searchParams.set('continueUrl', LOGIN_URL);
  }
  return appUrl.toString();
};

const escapeHtml = (value: string) => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const buildVerificationHtml = (displayName: string, link: string) => {
  const safeName = escapeHtml(displayName);
  const safeLink = escapeHtml(link);
  return `<!DOCTYPE html>
<html lang="sr">
  <body style="font-family: Inter, Helvetica, Arial, sans-serif; margin:0; padding:0; background:#0a0a0a; color:#f8f4f0;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr>
        <td align="center" style="padding:48px 16px;">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px; background:#111827; border-radius:24px; overflow:hidden;">
            <tr>
              <td style="padding:32px; text-align:center; background:#111827;">
                <p style="margin:0 0 20px; color:#facc15; font-size:13px; font-weight:700; letter-spacing:3px;">ELITE VIP TIPS</p>
                <h1 style="margin:0; font-size:28px; line-height:1.1; color:#facc15;">Potvrdite email adresu</h1>
                <p style="margin:16px 0 0; color:#d1d5db;">Završite registraciju Elite VIP Tips naloga koristeći donji link.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:32px; color:#e5e7eb;">
                <p>Zdravo ${safeName},</p>
                <p>Hvala što ste se registrovali. Kliknite na dugme ispod da potvrdite svoju email adresu i aktivirate pristup.</p>
                <p style="text-align:center; margin:32px 0;"><a href="${safeLink}" style="display:inline-block; padding:16px 28px; background:#facc15; color:#111827; text-decoration:none; font-weight:700; border-radius:9999px;">Potvrdite email adresu</a></p>
                <p>Ako niste tražili ovaj email, slobodno ga ignorišite.</p>
                <p style="margin:0; color:#9ca3af;">Elite VIP Tips</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};

const buildResetHtml = (link: string) => {
  const safeLink = escapeHtml(link);
  return `<!DOCTYPE html>
<html lang="sr">
  <body style="font-family: Inter, Helvetica, Arial, sans-serif; margin:0; padding:0; background:#0a0a0a; color:#f8f4f0;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr>
        <td align="center" style="padding:48px 16px;">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px; background:#111827; border-radius:24px; overflow:hidden;">
            <tr>
              <td style="padding:32px; text-align:center; background:#111827;">
                <p style="margin:0 0 20px; color:#facc15; font-size:13px; font-weight:700; letter-spacing:3px;">ELITE VIP TIPS</p>
                <h1 style="margin:0; font-size:28px; line-height:1.1; color:#facc15;">Reset lozinke</h1>
                <p style="margin:16px 0 0; color:#d1d5db;">Podesite novu lozinku putem sledećeg linka.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:32px; color:#e5e7eb;">
                <p>Zatražena je promena lozinke za vaš Elite VIP Tips nalog.</p>
                <p style="text-align:center; margin:32px 0;"><a href="${safeLink}" style="display:inline-block; padding:16px 28px; background:#facc15; color:#111827; text-decoration:none; font-weight:700; border-radius:9999px;">Resetuj lozinku</a></p>
                <p>Ako niste tražili reset lozinke, možete bezbedno ignorisati ovaj email.</p>
                <p style="margin:0; color:#9ca3af;">Elite VIP Tips</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
};

const buildWelcomeHtml = (name: string, planName?: string) => `<!DOCTYPE html>
<html lang="sr">
  <body style="font-family: Inter, Helvetica, Arial, sans-serif; margin:0; padding:0; background:#0a0a0a; color:#f8f4f0;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr>
        <td align="center" style="padding:48px 16px;">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px; background:#111827; border-radius:24px; overflow:hidden;">
            <tr>
              <td style="padding:32px; text-align:center; background:#111827;">
                <h1 style="margin:0; font-size:28px; line-height:1.1; color:#facc15;">Dobrodošli u Elite VIP Tips</h1>
                <p style="margin:16px 0 0; color:#d1d5db;">Vaš nalog je aktivan i spreman za VIP savete.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:32px; color:#e5e7eb;">
                <p>Zdravo ${name},</p>
                <p>Hvala što ste se priključili. Vaš paket je: <strong>${planName || 'FREE'}</strong>. Ulogujte se i pratite dnevne VIP analize.</p>
                <p style="margin:0; color:#9ca3af;">Elite VIP Tips</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

const buildContactHtml = (name: string, email: string, subject: string, message: string) => `<!DOCTYPE html>
<html lang="sr">
  <body style="font-family: Inter, Helvetica, Arial, sans-serif; margin:0; padding:0; background:#0a0a0a; color:#f8f4f0;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation">
      <tr>
        <td align="center" style="padding:48px 16px;">
          <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px; background:#111827; border-radius:24px; overflow:hidden;">
            <tr>
              <td style="padding:32px; text-align:center; background:#111827;">
                <h1 style="margin:0; font-size:28px; line-height:1.1; color:#facc15;">Nova poruka sa sajta</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:32px; color:#e5e7eb;">
                <p><strong>Ime:</strong> ${name}</p>
                <p><strong>Email:</strong> ${email}</p>
                <p><strong>Naslov:</strong> ${subject}</p>
                <p><strong>Poruka:</strong></p>
                <p style="white-space:pre-wrap;">${message}</p>
                <p style="margin:24px 0 0; color:#9ca3af;">Elite VIP Tips</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

const sendEmail = async (options: Record<string, unknown>) => {
  const client = resend();
  return sendCheckedEmail(client, options);
};

const safeString = (value?: unknown) => String(value ?? '').trim();

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== 'POST') {
    sendJson(response, 405, { error: 'Method not allowed.' });
    return;
  }

  if (!RESEND_API_KEY) {
    sendJson(response, 500, { error: 'Resend email is not configured.' });
    return;
  }

  try {
    const body = await readBody(request);
    const type = safeString(body.type) as string;

    if (type === 'verification') {
      const email = safeString(body.email);
      if (!EMAIL_PATTERN.test(email) || email.length > 254) {
        sendJson(response, 400, { error: 'Email is required for verification email.' });
        return;
      }

      const tokenData = await verifyIdToken(request.headers.authorization?.toString());
      if (!tokenData || tokenData.email?.toLowerCase() !== email.toLowerCase()) {
        sendJson(response, 401, { error: 'Unauthorized verification email request.' });
        return;
      }

      const { adminAuth } = initAdminSdk();
      const generatedLink = await adminAuth.generateEmailVerificationLink(email, buildActionCodeSettings());
      const verificationLink = buildAppActionLink(generatedLink);
      const displayName = tokenData.name || email.split('@')[0];
      const payload: Record<string, unknown> = {
        from: RESEND_FROM_EMAIL,
        to: email,
        subject: 'Potvrdite email adresu - Elite VIP Tips',
        html: buildVerificationHtml(escapeEmailHtml(displayName), verificationLink),
      };

      await sendEmail(payload);
      sendJson(response, 200, { success: true });
      return;
    }

    if (type === 'passwordReset') {
      const email = safeString(body.email);
      if (!EMAIL_PATTERN.test(email) || email.length > 254) {
        sendJson(response, 400, { error: 'Email is required for password reset.' });
        return;
      }

      const { adminAuth } = initAdminSdk();
      let generatedLink: string;
      try {
        generatedLink = await adminAuth.generatePasswordResetLink(email, buildActionCodeSettings());
      } catch (error) {
        if ((error as { code?: string })?.code === 'auth/user-not-found') {
          sendJson(response, 200, { success: true });
          return;
        }
        throw error;
      }
      const resetLink = buildAppActionLink(generatedLink);
      const payload: Record<string, unknown> = {
        from: RESEND_FROM_EMAIL,
        to: email,
        subject: 'Reset lozinke - Elite VIP Tips',
        html: buildResetHtml(resetLink),
      };

      await sendEmail(payload);
      sendJson(response, 200, { success: true });
      return;
    }

    if (type === 'welcome') {
      const email = safeString(body.email);
      const name = safeString(body.name);
      const planName = safeString(body.planName) || 'FREE';
      if (!EMAIL_PATTERN.test(email) || email.length > 254 || !name || name.length > 80 || planName.length > 60) {
        sendJson(response, 400, { error: 'Email and name are required for welcome email.' });
        return;
      }

      const tokenData = await verifyIdToken(request.headers.authorization?.toString());
      if (!tokenData?.email || tokenData.email.toLowerCase() !== email.toLowerCase()) {
        sendJson(response, 401, { error: 'Unauthorized welcome email request.' });
        return;
      }

      const templateId = RESEND_TEMPLATE_WELCOME_ID;
      const payload: Record<string, unknown> = {
        from: RESEND_FROM_EMAIL,
        to: email,
      };

      if (templateId) {
        payload.template = templateId;
        payload.template_data = {
          name,
          plan_name: planName,
          login_url: `${APP_URL.replace(/\/+$/, '')}/login`,
          support_email: RESEND_FROM_EMAIL,
        };
      } else {
        payload.subject = 'Dobrodošli u Elite VIP Tips';
        payload.html = buildWelcomeHtml(escapeEmailHtml(name), escapeEmailHtml(planName));
      }

      await sendEmail(payload);
      sendJson(response, 200, { success: true });
      return;
    }

    if (type === 'contact') {
      const name = safeString(body.name);
      const email = safeString(body.email);
      const subject = safeString(body.subject);
      const message = safeString(body.message);
      if (!name || name.length > 80 || !EMAIL_PATTERN.test(email) || email.length > 254
        || !subject || subject.length > 160 || !message || message.length > 4000) {
        sendJson(response, 400, { error: 'All contact fields are required.' });
        return;
      }

      const templateId = RESEND_TEMPLATE_CONTACT_ID;
      const payload: Record<string, unknown> = {
        from: RESEND_FROM_EMAIL,
        to: RESEND_CONTACT_TO_EMAIL,
        replyTo: email,
      };

      if (templateId) {
        payload.template = templateId;
        payload.template_data = {
          from_name: name,
          from_email: email,
          subject,
          message,
          reply_to: email,
        };
      } else {
        payload.subject = `Nova kontakt poruka: ${subject}`;
        payload.html = buildContactHtml(...[name, email, subject, message].map(escapeEmailHtml) as [string, string, string, string]);
      }

      await sendEmail(payload);
      sendJson(response, 200, { success: true });
      return;
    }

    sendJson(response, 400, { error: 'Unsupported email type.' });
  } catch (error) {
    if (error instanceof RequestBodyError) {
      sendJson(response, error.status, { error: error.message });
      return;
    }
    if (error instanceof SyntaxError) {
      sendJson(response, 400, { error: 'Neispravan JSON zahtev.' });
      return;
    }
    const message = error instanceof Error ? error.message : 'Internal server error';
    console.error('Resend email handler error:', message);
    sendJson(response, 502, { error: 'Slanje emaila nije uspelo. Pokusajte ponovo.' });
  }
}
