import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import express from 'express';
import type { ApiHandler } from '../http/apiDispatcher.js';
import { publicFootballRoute } from '../publicFootball/routes.js';

type HandlerLoader = () => Promise<{ default: ApiHandler }>;
const footballProviders: HandlerLoader = () => import('../../api/football-providers.js');
const worldCup: HandlerLoader = () => import('../../api/world-cup.js');
const analytics: HandlerLoader = () => import('../../api/football-analytics.js');
const publicFootball: HandlerLoader = () => import('../publicFootball/http.js');
const endpoints = {
  '/api/fetch-daily-sports': () => import('../../api/fetch-daily-sports.js'),
  '/api/football-data': footballProviders,
  '/api/pitch-matches': footballProviders,
  '/api/fetch-fixture-result': footballProviders,
  '/api/football-providers': footballProviders,
  '/api/world-cup-seed': worldCup,
  '/api/world-cup-results': worldCup,
  '/api/world-cup': worldCup,
  '/api/generate-daily-analysis': () => import('../../api/generate-daily-analysis.js'),
  '/api/resend-email': () => import('../../api/resend-email.js'),
  '/api/daily-picks': () => import('../../api/daily-picks.js'),
  '/api/daily-results': () => import('../../api/daily-results.js'),
  '/api/ticket-purchases': () => import('../../api/ticket-purchases.js'),
  '/api/football-analytics': analytics,
} satisfies Record<string, HandlerLoader>;

const prerendered = new Set(['/contact','/faq','/terms','/bankroll-management','/daily-analysis','/early-information','/history','/stats']);
const spa = new Set(['/tickets','/table','/results','/live-results','/live','/statistics','/cesta-pitanja','/daily-tips','/dnevne-analize','/dnevni-tipovi','/legal','/pravila-koriscenja','/login','/register','/checkout','/auth-action','/dashboard','/pricing','/vip','/vip-tips']);
const noindex = new Set(['/login','/register','/checkout','/auth-action','/dashboard','/pricing','/vip','/vip-tips','/app.html']);
const isUnder = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + '/');
const isPrivateShell = (path: string) => noindex.has(path) || isUnder(path,'/admin') || isUnder(path,'/__/auth');

function finish(response: ServerResponse, status: number, value: string, mime: string) {
  response.statusCode = status;
  response.setHeader('Content-Type', mime);
  response.setHeader('Cache-Control', 'private, no-store');
  response.end(value);
}
const json = (response: ServerResponse, status: number, message: string) => finish(response, status, JSON.stringify({ error: message }), 'application/json; charset=utf-8');
const plain = (response: ServerResponse, status: number, message: string) => finish(response, status, message, 'text/plain; charset=utf-8');

type Options = {
  staticDir: string;
  mode: 'preview' | 'production';
  apiHandlers?: Readonly<Record<string, HandlerLoader>>;
  publicHandler?: HandlerLoader;
};

export function createPortableServer(options: Options) {
  // Express exposes serve-static, which only needs Node request/response; its public Express type is narrower.
  const assets = express.static(resolve(options.staticDir), {
    dotfiles: 'deny', index: false, redirect: false,
    setHeaders(response, path) {
      if (path.endsWith('/sw.js')) response.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      else if (path.endsWith('.html')) response.setHeader('Cache-Control', response.hasHeader('X-Robots-Tag') ? 'private, no-store' : 'no-cache');
      else if (/[/\\]assets[/\\][^/\\]+-[\w-]{8,}\.[^.]+$/.test(path)) response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }) as unknown as (request: IncomingMessage, response: ServerResponse, next: (error?: Error) => void) => void;
  const api = options.apiHandlers ?? endpoints;
  const projection = options.publicHandler ?? publicFootball;
  // Serve the existing Vite output with GET/HEAD, validators and ranges. Do not
  // install an Express JSON parser: API code retains the original stream.
  const serveStatic = (request: IncomingMessage, response: ServerResponse) => new Promise<boolean>((ok, reject) => {
    const ended = () => { cleanup(); ok(true); };
    const cleanup = () => { response.removeListener('finish', ended); response.removeListener('close', ended); };
    response.once('finish', ended);
    response.once('close', ended);
    assets(request, response, (error?: Error) => { cleanup(); if (error) reject(error); else ok(false); });
  });
  const route: ApiHandler = async (request, response) => {
    const target = request.url ?? '/';
    const rawPath = target.split('?')[0];
    if (target.length > 8192) return plain(response, 414, 'Adresa je predugačka.');
    // Accept only normal origin-form request targets. Route on the same normalized
    // pathname that the handler sees; never turn a path into a redirect host.
    if (!target.startsWith('/') || target.startsWith('//') || /\\|%2f|%5c|%(?![a-f\d]{2})/i.test(rawPath))
      return plain(response, 400, 'Neispravna adresa.');
    const url = new URL(target, 'http://localhost');
    const path = url.pathname;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (options.mode === 'preview' || isPrivateShell(path)) response.setHeader('X-Robots-Tag', 'noindex, follow');
    if (options.mode === 'preview') {
      // The tracked frontend falls back to live Firebase configuration at build
      // time. This preview is for local HTML/assets only, never real sign-in.
      response.setHeader('Content-Security-Policy', "connect-src 'self'; frame-src 'none'; form-action 'self'; base-uri 'self'");
    }
    if (options.mode === 'production' && request.headers.host?.toLowerCase() === 'www.eliteviptips.com') {
      response.statusCode = 308;
      response.setHeader('Location', 'https://eliteviptips.com' + path + url.search);
      response.end();
      return;
    }
    // Unlike Vercel, this origin does not know whether a reverse-proxy header is
    // authenticated and sanitized. Existing IP logic falls back to socket IP.
    delete request.headers['x-vercel-forwarded-for'];
    delete request.headers['x-forwarded-for'];
    const page = publicFootballRoute(path);
    if (path === '/api/public-football' || page || (path === '/api/football-analytics' && url.searchParams.get('public') === '1')) {
      // Same read-only boundary as the original wrapper. Do not cold-load the
      // private analytics importer or write handlers for a public SSR request.
      url.searchParams.set('public', '1');
      if (page) for (const [key, value] of Object.entries(page)) url.searchParams.set(key, value);
      // For friendly URLs retain the path: the existing H2H canonicalizer uses it.
      request.url = path + '?' + url.searchParams.toString();
      await (await projection()).default(request, response);
      return;
    }
    if (isUnder(path, '/api')) {
      if (!Object.hasOwn(api, path)) return json(response, 404, 'API route not found.');
      request.url = path + url.search;
      await (await api[path]()).default(request, response);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      return plain(response, 405, 'Metod nije podržan.');
    }
    let filename: string | undefined;
    if (path === '/') filename = '/index.html';
    else if (prerendered.has(path)) filename = path + '.html';
    else if (spa.has(path) || path === '/__/auth/action' || isUnder(path,'/admin')) filename = '/app.html';
    request.url = filename ?? path;
    if (await serveStatic(request, response)) return;
    if (filename) return plain(response, 503, 'Tražena stranica trenutno nije dostupna.');
    // Keep a real 404: this existing handler exits before any snapshot/query.
    request.url = '/api/football-analytics?public=1&page=not-found';
    await (await projection()).default(request, response);
  };
  return createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 15_000, requestTimeout: 60_000, keepAliveTimeout: 5_000 },
    (request, response) => {
      // Observe malformed/aborted request streams even when a route returned early.
      request.on('error', () => { if (!response.destroyed) response.destroy(); });
      void Promise.resolve(route(request, response)).catch(() => {
        if (response.destroyed) return;
        if (response.headersSent) return response.destroy();
        const apiRequest = isUnder((request.url ?? '').split('?')[0], '/api');
        if (apiRequest) json(response, 503, 'Servis trenutno nije dostupan.');
        else plain(response, 503, 'Stranica trenutno nije dostupna.');
      });
    });
}
