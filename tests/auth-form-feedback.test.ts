import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { getEmailVerificationNotice } from '../src/utils/authFeedback.ts';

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

  assert.match(authAction, /navigate\([\s\S]*?state: \{ emailVerified: true \}/);
  assert.match(login, /location\.state\?\.emailVerified === true/);
  assert.match(login, /searchParams\.get\('verified'\)/);
  assert.match(register, /Javni FREE tipovi dostupni su svima/);
  assert.match(register, /Dodatni FREE tipovi dostupni su odobrenim nalozima/);
  assert.match(register, /VIP pristup se aktivira nakon odobrenja administratora/);
});

test('direct URL hint stays neutral while the successful verification route confirms email', () => {
  const directEntryNotice = getEmailVerificationNotice(false, '1');
  assert.match(directEntryNotice, /Ako ste otvorili verifikacioni link/);
  assert.doesNotMatch(directEntryNotice, /Email adresa je uspešno potvrđena/);
  assert.equal(getEmailVerificationNotice(false, null), '');
  assert.equal(
    getEmailVerificationNotice(true, null),
    'Email adresa je uspešno potvrđena. Možete se prijaviti.',
  );
});
