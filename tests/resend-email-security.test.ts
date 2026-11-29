import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

const previousResendKey = process.env.RESEND_API_KEY;
process.env.RESEND_API_KEY = 'isolated-test-key';
const { default: handler } = await import('../api/resend-email.ts');
if (previousResendKey === undefined) delete process.env.RESEND_API_KEY;
else process.env.RESEND_API_KEY = previousResendKey;

test('anonymous clients cannot send welcome email to an arbitrary recipient', async () => {
  const request = Object.assign(Readable.from([JSON.stringify({
    type: 'welcome', email: 'victim@example.test', name: 'Victim', planName: 'ELITE',
  })]), { method: 'POST', url: '/api/resend-email', headers: {} });
  const response = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; },
    end(value: string) { this.body = value; },
  };

  await handler(request as any, response as any);
  assert.equal(response.statusCode, 401);
  assert.deepEqual(JSON.parse(response.body), { error: 'Unauthorized welcome email request.' });
});

test('email endpoint rejects oversized bodies before parsing or sending', async () => {
  const request = Object.assign(Readable.from([Buffer.alloc(16 * 1024 + 1, 65)]), {
    method: 'POST', url: '/api/resend-email', headers: {},
  });
  const response = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; },
    end(value: string) { this.body = value; },
  };

  await handler(request as any, response as any);
  assert.equal(response.statusCode, 413);
  assert.deepEqual(JSON.parse(response.body), { error: 'Zahtev je prevelik.' });
});

test('oversized Firebase auth tokens are rejected without initializing Firebase Admin', async () => {
  const request = Object.assign(Readable.from([JSON.stringify({ type: 'verification', email: 'user@example.test' })]), {
    method: 'POST', url: '/api/resend-email', headers: { authorization: `Bearer ${'x'.repeat(16 * 1024 + 1)}` },
  });
  const response = {
    statusCode: 200, headers: {} as Record<string, string>, body: '',
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; },
    end(value: string) { this.body = value; },
  };
  await handler(request as any, response as any);
  assert.equal(response.statusCode, 401);
});

test('contact messages validate address and field lengths before sending', async () => {
  const request = Object.assign(Readable.from([JSON.stringify({
    type: 'contact', name: 'Nemanja', email: 'not-an-email', subject: 'Pitanje', message: 'Zdravo',
  })]), { method: 'POST', url: '/api/resend-email', headers: {} });
  const response = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; },
    end(value: string) { this.body = value; },
  };

  await handler(request as any, response as any);
  assert.equal(response.statusCode, 400);
});
