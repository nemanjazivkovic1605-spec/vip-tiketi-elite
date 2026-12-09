import { accessSync, constants } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPortableServer } from './router.js';

const mode = process.env.EVT_NODE_MODE ?? 'preview';
if (mode !== 'preview' && mode !== 'production') throw new Error('EVT_NODE_MODE must be preview or production.');
if (process.env.VERCEL === '1' || (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== mode)) {
  throw new Error('Conflicting deployment flags; refusing to start.');
}
// The pinned app has several separate VERCEL_ENV production safety checks.
// Retain their behavior in the standalone process, but never pretend to run on
// Vercel (including its trusted-edge headers).
process.env.VERCEL_ENV = mode;
process.env.NODE_ENV = 'production';
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
const host = process.env.HOST ?? '127.0.0.1';
if (mode === 'preview' && host !== '127.0.0.1' && host !== '::1')
  throw new Error('This preview is local-only. Use an isolated frontend build and test credentials before an internet-facing preview.');
if (mode === 'preview' && [
  'FIREBASE_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'CRON_SECRET',
  'ANALYTICS_DATABASE_URL', 'PREVIEW_ANALYTICS_DATABASE_URL', 'TURSO_DATABASE_URL',
  'TURSO_AUTH_TOKEN', 'TURSO_SNAPSHOT_WRITE_AUTH_TOKEN', 'PREVIEW_TURSO_AUTH_TOKEN',
  'PREVIEW_TURSO_SNAPSHOT_WRITE_AUTH_TOKEN', 'RESEND_API_KEY', 'GEMINI_API_KEY',
].some(key => Boolean(process.env[key]))) throw new Error('Live credentials are not allowed in this local transport preview.');

const staticDir = fileURLToPath(new URL('../../dist/', import.meta.url));
for (const name of ['index.html', 'app.html']) accessSync(new URL('../../dist/' + name, import.meta.url), constants.R_OK);
accessSync(new URL('../publicFootball/view.js', import.meta.url), constants.R_OK);

const server = createPortableServer({ mode, staticDir });
server.listen(port, host, () => console.log(`EliteVIPTips transport: ${mode}; listening on port ${port}.`));
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
