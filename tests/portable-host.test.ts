import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPortableServer } from '../server/portable/router.js';
import type { ApiHandler } from '../server/http/apiDispatcher.js';

type TestResult = { status: number | undefined; headers: IncomingHttpHeaders; body: string };
const loader = (handler: ApiHandler) => async () => ({ default: handler });

const projection: ApiHandler = (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  res.statusCode = url.searchParams.get('page') === 'not-found' ? 404 : 200;
  res.end(JSON.stringify({ path: url.pathname, query: Object.fromEntries(url.searchParams) }));
};

async function start(t: { after: (callback: () => Promise<void>) => void }, mode: 'preview' | 'production' = 'production', inject = true) {
  const staticDir = await mkdtemp(join(tmpdir(), 'evt-host-unit-'));
  const app: ApiHandler = async (req, res) => {
    let body = '';
    for await (const value of req) body += value.toString();
    res.end(JSON.stringify({ url: req.url, auth: req.headers.authorization, body, forged: req.headers['x-forwarded-for'] }));
  };
  const server = createPortableServer({ staticDir, mode, ...(inject ? {
    publicHandler: loader(projection),
    apiHandlers: {
      '/api/world-cup-results': loader(app),
      '/api/fetch-fixture-result': loader(app),
    },
  } : {}) });
  t.after(async () => {
    const done = once(server, 'close');
    server.close();
    await done;
    await rm(staticDir, { recursive: true, force: true });
  });
  await mkdir(join(staticDir, 'assets'));
  for (const [filename, content] of Object.entries({
    'index.html': '<h1>Home fixture</h1>',
    'history.html': '<h1>History fixture</h1>',
    'stats.html': '<h1>Stats fixture</h1>',
    'app.html': '<h1>SPA fixture</h1>',
    'robots.txt': 'User-agent: *',
    'sw.js': '// synthetic',
    'assets/index-abcdef12.js': '// synthetic hashed asset',
    '.env': 'synthetic hidden file',
  })) await writeFile(join(staticDir, filename), content);
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  return server;
}

function call(server: Server, path: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<TestResult> {
  const address = server.address();
  assert(address && typeof address !== 'string');
  return new Promise((resolve, reject) => {
    const out = request({ port: address.port, hostname: '127.0.0.1', path, method: options.method ?? 'GET', headers: options.headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      res.on('error', reject);
    });
    out.on('error', reject);
    out.end(options.body);
  });
}

test('original prerenders, SPA aliases, auth action and static assets retain semantics', async t => {
  const server = await start(t);
  for (const [path, body] of [['/', 'Home'], ['/history','History'], ['/stats','Stats'], ['/tickets','SPA'], ['/cesta-pitanja','SPA'], ['/admin/settings','SPA'], ['/__/auth/action?oobCode=synthetic','SPA'], ['/login','SPA']]) {
    const result = await call(server,path);
    assert.equal(result.status,200,path);
    assert.match(result.body, new RegExp(body), path);
    assert.equal(result.headers['x-frame-options'],'DENY',path);
    assert.equal(result.headers['x-content-type-options'],'nosniff',path);
    if (path.startsWith('/admin') || path.startsWith('/__/auth') || path === '/login') {
      assert.equal(result.headers['x-robots-tag'],'noindex, follow');
      assert.equal(result.headers['cache-control'],'private, no-store');
    }
  }
  const head = await call(server, '/history', { method: 'HEAD' });
  assert.equal(head.status,200);
  assert.equal(head.body,'');
  assert.equal((await call(server, '/robots.txt')).body,'User-agent: *');
  assert.equal((await call(server, '/sw.js')).headers['cache-control'],'no-cache, no-store, must-revalidate');
  const hashed = await call(server,'/assets/index-abcdef12.js');
  assert.match(String(hashed.headers['cache-control']),/immutable/);
  assert.ok(hashed.headers.etag);
  assert.equal((await call(server,'/assets/index-abcdef12.js', { headers: { 'If-None-Match': hashed.headers.etag } })).status,304);
});

test('football routes use the public projection, with canonical URLs and forced paths', async t => {
  const server = await start(t);
  for (const [path, page] of [['/fudbal','overview'], ['/match-finder?league=league-1&page=not-found','finder'], ['/fudbal/lige/premier','league'], ['/fudbal/utakmice/00000000000000000000000000000001','match'], ['/timovi','teams'], ['/statistika/team-a','team'], ['/h2h','h2h'], ['/h2h/team-a/team-b','pair'], ['/analize-danas','today'], ['/lige/premier','league-alias'], ['/utakmice/00000000000000000000000000000001','match-alias'], ['/sitemap.xml','sitemap'], ['/sitemaps/lige-1.xml','sitemap']]) {
    const result = await call(server,path);
    assert.equal(result.status,200,path);
    const value = JSON.parse(result.body);
    assert.equal(value.path,path.split('?')[0]);
    assert.equal(value.query.page,page,path);
    assert.equal(value.query.public,'1',path);
  }
  const alias = await call(server,'/api/public-football?action=finder&public=0');
  assert.equal(JSON.parse(alias.body).query.public,'1');
  assert.equal(JSON.parse(alias.body).query.action,'finder');
  const publicAnalytics = await call(server,'/api/football-analytics?public=1&action=overview');
  assert.equal(JSON.parse(publicAnalytics.body).query.action,'overview');
});

test('legacy API forwards original operation, auth and raw body; never trusts incoming forwarded IP', async t => {
  const server = await start(t);
  const body = '{ "fixture": 10 }';
  const result = await call(server,'/api/fetch-fixture-result?action=unknown&x=1', {
    method:'POST', body, headers: { Authorization:'Bearer synthetic-token', 'Content-Type':'application/json', 'X-Forwarded-For':'192.0.2.123' },
  });
  assert.deepEqual(JSON.parse(result.body), {
    url:'/api/fetch-fixture-result?action=unknown&x=1', auth:'Bearer synthetic-token', body,
  });
  assert.equal((await call(server,'/api/new')).status,404);
  assert.match(String((await call(server,'/api')).headers['content-type']),/application\/json/);
});

test('fixed www target, unknown routes, preview policy and local-only error states', async t => {
  const server = await start(t);
  const redirect = await call(server,'/stats?view=week', { headers: { Host:'www.eliteviptips.com' } });
  assert.equal(redirect.status,308);
  assert.equal(redirect.headers.location,'https://eliteviptips.com/stats?view=week');
  assert.equal((await call(server,'//example.invalid/path', { headers: { Host:'www.eliteviptips.com' } })).status,400);
  assert.equal((await call(server,'/path%2fencoded')).status,400);
  assert.equal((await call(server,'/.env')).status,404);
  assert.equal((await call(server,'/missing')).status,404);
  assert.equal((await call(server,'/history',{ method:'POST' })).status,405);
  const preview = await start(t, 'preview');
  const home = await call(preview,'/', { headers: { Host:'www.eliteviptips.com' } });
  assert.equal(home.status,200);
  assert.equal(home.headers['x-robots-tag'],'noindex, follow');
  assert.match(String(home.headers['content-security-policy']),/connect-src 'self'/);
});

test('pinned application rejects requests at its original guards with no credentials or data calls', async t => {
  const server = await start(t, 'preview', false);
  const results = await call(server,'/api/daily-results');
  assert.equal(results.status,403);
  assert.equal(results.headers['cache-control'],'no-store');
  const admin = await call(server,'/api/football-analytics?action=status');
  assert.equal(admin.status,403);
  assert.equal(admin.headers['cache-control'],'private, no-store');
  assert.equal((await call(server,'/api/world-cup?action=seed&action=results')).status,400);
  const malformed = await call(server,'/api/public-football?page=unsupported');
  assert.equal(malformed.status,400);
  assert.equal((await call(server,'/no-such-evt-route')).status,404);
});
