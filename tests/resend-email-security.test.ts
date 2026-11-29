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
