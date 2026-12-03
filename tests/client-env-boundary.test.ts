import { deepStrictEqual } from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

const forbiddenClientEnvAliases = [
  { identifier: 'VITE_FOOTBALL_API_KEY', category: 'football provider credential alias' },
  { identifier: 'VITE_BASKETBALL_API_KEY', category: 'basketball provider credential alias' },
] as const;

const sourceExtensions = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue']);

function findForbiddenAliases(source: string): string[] {
  return forbiddenClientEnvAliases
    .filter(({ identifier }) => source.includes(identifier))
    .map(({ category }) => category);
}

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async entry => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(fullPath);
    return entry.isFile() && sourceExtensions.has(path.extname(entry.name).toLowerCase())
      ? [fullPath]
      : [];
  }));
  return nested.flat().sort();
}

test('client source does not reference server-only sports credential aliases', async () => {
  const sourceRoot = path.resolve('src');
  const files = await sourceFiles(sourceRoot);
  const violations: string[] = [];

  for (const file of files) {
    const source = await readFile(file, 'utf8');
    const categories = findForbiddenAliases(source);
    for (const category of categories) {
      violations.push(`${path.relative(sourceRoot, file)} (${category})`);
    }
  }

  deepStrictEqual(
    violations,
    [],
    'Remove server-only sports credential aliases from client source.',
  );
});

test('policy catches direct and bracketed references in synthetic source', () => {
  deepStrictEqual(
    findForbiddenAliases('const value = import.meta.env.VITE_FOOTBALL_API_KEY;'),
    ['football provider credential alias'],
  );
  deepStrictEqual(
    findForbiddenAliases('const value = import.meta.env["VITE_BASKETBALL_API_KEY"];'),
    ['basketball provider credential alias'],
  );
});

test('policy permits public Firebase web configuration identifiers', () => {
  deepStrictEqual(
    findForbiddenAliases('const config = { apiKey: import.meta.env.VITE_FIREBASE_API_KEY };'),
    [],
  );
});
