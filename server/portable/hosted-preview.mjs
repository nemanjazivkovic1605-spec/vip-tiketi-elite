import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const dist = new URL('../../dist/', import.meta.url);
const paths = Object.freeze({
  '/': 'index.html',
  '/faq': 'faq.html',
  '/terms': 'terms.html',
  '/bankroll-management': 'bankroll-management.html',
  '/daily-analysis': 'daily-analysis.html',
  '/early-information': 'early-information.html',
});
const images = Object.freeze({
  '/favicon.svg': 'image/svg+xml',
  '/elite-football-hero.webp': 'image/webp',
  '/elite-football-hero-mobile.webp': 'image/webp',
  '/elite-football-hero.png': 'image/png',
});
const csp = [
  "default-src 'none'", "script-src 'none'", "connect-src 'none'", "object-src 'none'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
  "form-action 'none'", "frame-src 'none'", "frame-ancestors 'none'", "base-uri 'none'",
].join('; ');
const banner = '<aside lang="sr" role="status" style="background:#15110b;color:#fce2a3;padding:12px;text-align:center;font:600 16px system-ui;border:1px solid #a77f35">Izolovani pregled hostinga. Prijava, korisnički podaci, tiketi i živi fudbalski podaci nisu povezani.</aside>';

function disableExecution(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*\brel=["'](?:modulepreload|manifest|preconnect|dns-prefetch)["'][^>]*>/gi, '')
    .replace(/<body([^>]*)>/i, (_, attrs) => '<body' + attrs + '>' + banner);
}

function send(res, status, type, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.end(body);
}

export function createHostedPreview(staticDir = dist) {
  return createServer({ maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 15000 },
    async (req, res) => {
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Robots-Tag','noindex, nofollow');
      res.setHeader('Content-Security-Policy',csp);
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Referrer-Policy','no-referrer');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow','GET, HEAD');
        return send(res,405,'text/plain; charset=utf-8','Method not allowed.');
      }
      const target = req.url || '/';
      if (target.length > 2048 || !target.startsWith('/') || target.startsWith('//'))
        return send(res,400,'text/plain; charset=utf-8','Bad request.');
      const pathname = target.split('?')[0];
      if (pathname === '/_hosting-preview-health') { res.statusCode = 204; return res.end(); }
      if (pathname === '/robots.txt') return send(res,200,'text/plain; charset=utf-8','User-agent: *\nDisallow: /\n');
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        return send(res,503,'application/json; charset=utf-8','{"error":"API je isključen u izolovanom pregledu hostinga."}');
      }
      try {
        if (Object.hasOwn(paths,pathname)) {
          const html = await readFile(new URL(paths[pathname],staticDir),'utf8');
          return send(res,200,'text/html; charset=utf-8',disableExecution(html));
        }
        const type = Object.hasOwn(images,pathname) ? images[pathname] :
          /^\/assets\/[a-zA-Z0-9_-]+\.css$/.test(pathname) ? 'text/css; charset=utf-8' : undefined;
        if (type) {
          const file = new URL(pathname.slice(1),staticDir);
          const meta = await stat(file);
          if (!meta.isFile()) return send(res,404,'text/plain; charset=utf-8','Stranica nije dostupna u pregledu.');
          res.setHeader('Content-Type',type);
          res.setHeader('Content-Length',String(meta.size));
          return req.method === 'HEAD' ? res.end() : await pipeline(createReadStream(file),res);
        }
        return send(res,404,'text/plain; charset=utf-8','Stranica nije dostupna u pregledu.');
      } catch (e) {
        if (res.destroyed) return;
        if (res.headersSent) return res.destroy();
        return send(res,e?.code === 'ENOENT' && !Object.hasOwn(paths,pathname) ? 404 : 503,
          'text/plain; charset=utf-8','Pregled hostinga trenutno nije dostupan.');
      }
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST ?? '0.0.0.0';
  if (!['0.0.0.0','127.0.0.1','::','::1'].includes(host)) throw new Error('Invalid HOST.');
  const port = Number(process.env.PORT ?? 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');
  // This entrypoint deliberately neither loads the app/SSR/API modules nor
  // consumes any service credentials, even if accidentally injected.
  const server = createHostedPreview();
  server.listen(port,host,() => console.log(`Isolated hosting preview listening on port ${port}.`));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal,() => server.close(() => process.exit(0)));
}
