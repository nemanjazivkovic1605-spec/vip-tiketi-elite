import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const login = readFileSync(resolve(root, 'src/pages/Login.tsx'), 'utf8');
const register = readFileSync(resolve(root, 'src/pages/Register.tsx'), 'utf8');
const authAction = readFileSync(resolve(root, 'src/pages/AuthAction.tsx'), 'utf8');

function assertAssociatedLabels(source: string, ids: string[]) {
  for (const id of ids) {
    assert.match(source, new RegExp(`<label htmlFor="${id}"`), `label for ${id}`);
    assert.match(source, new RegExp(`<input\\s+id="${id}"`), `input id ${id}`);
  }
}

test('login and registration fields have programmatically associated labels', () => {
  assertAssociatedLabels(login, ['login-email', 'login-password']);
  assertAssociatedLabels(register, [
    'register-name',
    'register-email',
    'register-password',
    'register-confirm-password',
  ]);
});

test('auth feedback is announced and email verification return explains access state', () => {
  for (const source of [login, register]) {
    assert.match(source, /role="alert"/);
    assert.match(source, /role="status" aria-live="polite"/);
  }

  assert.match(authAction, /navigate\('\/login\?verified=1'/);
  assert.match(login, /searchParams\.get\('verified'\) === '1'/);
  assert.match(login, /Email adresa je potvrđena/);
  assert.match(login, /FREE tipovi su dostupni nakon verifikacije/);
  assert.match(register, /VIP pristup se aktivira nakon odobrenja administratora/);
});
