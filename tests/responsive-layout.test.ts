import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const appCss = readFileSync(resolve(root, 'src/index.css'), 'utf8');
const footballCss = readFileSync(resolve(root, 'public/football.css'), 'utf8');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');
const tickets = readFileSync(resolve(root, 'src/pages/Tickets.tsx'), 'utf8');

test('SPA responsive rules allow shrink/wrapping without masking horizontal overflow', () => {
  assert.match(appCss, /:where\(\.flex, \.grid\) > \*\s*\{\s*min-width: 0;/);
  assert.match(appCss, /overflow-wrap: anywhere/);
  assert.doesNotMatch(appCss, /overflow-x\s*:\s*(?:hidden|clip)/);
  assert.doesNotMatch(appCss, /(?:user-scalable\s*=\s*no|maximum-scale\s*=\s*1)/i);
});

test('mobile form controls retain at least 16px text and native zoom-capable viewport', () => {
  assert.match(appCss, /@media\s*\(max-width:\s*768px\)[\s\S]*font-size:\s*max\(16px,\s*1em\)/);
  assert.match(html, /name="viewport" content="width=device-width, initial-scale=1(?:\.0)?"/);
});

test('server-rendered football pages have independent responsive and input sizing rules', () => {
  assert.match(footballCss, /@media\(max-width:768px\)\{[^{}]*\.fp-filter-grid input,\.fp-filter-grid select,\.fp-season-filter select\{font-size:16px/);
  assert.match(footballCss, /overflow-wrap:anywhere/);
  assert.doesNotMatch(footballCss, /overflow-x\s*:\s*(?:hidden|clip)/);
});

test('ticket detail close control is a 44px-or-larger foreground hit target', () => {
  const button = tickets.match(/<button(?:(?!<button)[\s\S])*?aria-label="Zatvori detalje tiketa"[^>]*>/);
  assert.ok(button, 'ticket details close button exists');
  const layer = Number(button[0].match(/\bz-(\d+)\b/)?.[1]);
  const blockSize = Number(button[0].match(/\b(?:min-)?h-(\d+)\b/)?.[1]);
  const inlineSize = Number(button[0].match(/\b(?:min-)?w-(\d+)\b/)?.[1]);
  assert.ok(layer >= 10, 'close button sits above the ordinary modal content');
  assert.ok(blockSize >= 11 && inlineSize >= 11, 'both target dimensions are at least 44px');
  assert.match(button[0], /onClick=\{\(\) => setSelectedTip\(null\)\}/);
});
