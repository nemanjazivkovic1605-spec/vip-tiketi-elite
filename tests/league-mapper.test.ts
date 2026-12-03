import assert from 'node:assert/strict';
import test from 'node:test';
import { formatLeagueName, isUnknownLeague } from '../src/utils/leagueMapper.js';

test('formats explicit English Premier League labels consistently', () => {
  for (const value of [
    'E0',
    'PL',
    'EPL',
    'Premier League',
    'English Premier League',
    'England Premier League',
    'England: Premier League',
    'Premier League (England)',
  ]) {
    assert.equal(formatLeagueName(value), 'Premier League', value);
  }
  assert.equal(formatLeagueName('English Premier League · 2026/27'), 'Premier League · 2026/27');
});

test('does not infer the English top flight from country or another English division', () => {
  assert.equal(formatLeagueName('E1'), 'Championship');
  assert.equal(formatLeagueName('E2'), 'League One');
  assert.equal(formatLeagueName('E3'), 'League Two');
  assert.equal(formatLeagueName('Championship'), 'Championship');
  assert.equal(formatLeagueName('National League'), 'National League');
  assert.equal(formatLeagueName('England'), 'England');
  assert.equal(formatLeagueName('E99'), 'Nepoznata liga');
  assert.equal(formatLeagueName(''), 'Nepoznata liga');
  assert.equal(isUnknownLeague('E99'), true);
});
