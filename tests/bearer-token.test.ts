import test from 'node:test';
import assert from 'node:assert/strict';
import { readBearerToken } from '../server/http/bearerToken.ts';

test('Bearer token parser rejects oversized, empty and malformed authorization headers before use', () => {
  assert.equal(readBearerToken(undefined), null);
  assert.equal(readBearerToken('Basic abc'), null);
  assert.equal(readBearerToken('Bearer token with spaces'), null);
  assert.equal(readBearerToken('Bearer '), null);
  assert.equal(readBearerToken(`Bearer ${'x'.repeat(16 * 1024 + 1)}`), null);
  assert.equal(readBearerToken('bearer valid-token'), 'valid-token');
});
