import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

type WorkerEvent = { request?: { mode: string; method: string }; respondWith?: (value: Promise<unknown>) => void; waitUntil?: (value: Promise<unknown>) => void };

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

test('offline worker caches only its fallback and never intercepts API requests', async () => {
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const added: string[] = [];
  const deleted: string[] = [];
  let fetches = 0;
  const fallback = { offline: true };
  const cache = { add: async (path: string) => { added.push(path); } };
  const caches = {
    open: async () => cache,
    keys: async () => ['elite-offline-old', 'unrelated-cache', 'elite-offline-v1'],
    delete: async (key: string) => { deleted.push(key); },
    match: async () => fallback,
  };
  const self = {
    addEventListener: (name: string, listener: (event: WorkerEvent) => void) => listeners.set(name, listener),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  };
  runInNewContext(source, { self, caches, fetch: async () => { fetches += 1; throw new Error('offline'); }, Response: { error: () => null } });

  let installing!: Promise<unknown>;
  listeners.get('install')!({ waitUntil: (value) => { installing = value; } });
  await installing;
  assert.deepEqual(added, ['/offline.html']);

  let activating!: Promise<unknown>;
  listeners.get('activate')!({ waitUntil: (value) => { activating = value; } });
  await activating;
  assert.deepEqual(deleted, ['elite-offline-old']);

  let intercepted = false;
  listeners.get('fetch')!({ request: { mode: 'cors', method: 'GET' }, respondWith: () => { intercepted = true; } });
  assert.equal(intercepted, false);
  assert.equal(fetches, 0);

  let response!: Promise<unknown>;
  listeners.get('fetch')!({ request: { mode: 'navigate', method: 'GET' }, respondWith: (value) => { response = value; } });
  assert.equal(await response, fallback);
  assert.equal(fetches, 1);
});

test('manifest has install icons and offline page contains no private data', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scope, '/');
  assert.deepEqual(manifest.icons.filter((icon: { type: string }) => icon.type === 'image/png').map((icon: { sizes: string }) => icon.sizes), ['192x192', '512x512']);
  const offline = readFileSync(new URL('../public/offline.html', import.meta.url), 'utf8');
  assert.match(offline, /Nema internet veze/);
  assert.doesNotMatch(offline, /Firestore|API_KEY|ticketId/);
});
