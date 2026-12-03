const safeMessages = new Map([
  ['auth/email-already-in-use', 'Email adresa je već registrovana.'],
  ['auth/invalid-email', 'Unesite ispravnu email adresu.'],
  ['auth/invalid-credential', 'Neispravna email adresa ili lozinka.'],
  ['auth/user-not-found', 'Neispravna email adresa ili lozinka.'],
  ['auth/wrong-password', 'Neispravna email adresa ili lozinka.'],
  ['auth/weak-password', 'Lozinka mora imati najmanje 6 karaktera.'],
  ['auth/too-many-requests', 'Previše pokušaja. Sačekajte nekoliko minuta.'],
  ['auth/expired-action-code', 'Link je istekao. Zatražite novi email.'],
  ['auth/invalid-action-code', 'Link nije važeći. Zatražite novi email.'],
]);

export function publicAuthError(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') return fallback;
  const { code, name } = error as { code?: unknown; name?: unknown };
  const key = typeof code === 'string' ? code : name;
  return typeof key === 'string' ? safeMessages.get(key) ?? fallback : fallback;
}
