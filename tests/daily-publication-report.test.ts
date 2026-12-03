import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DailyPublicationReport, { type DailyPublicationReportData } from '../src/components/admin/analytics/DailyPublicationReport';

const history: DailyPublicationReportData = {
  date: '2026-12-03',
  checkedAt: '2026-12-03T09:03:00Z',
  projectionCount: 3,
  latestObservedPublishedAt: '2026-12-01T08:45:00Z',
  latestObservedAutomatedPublishedAt: '2026-12-01T08:44:00Z',
  truncated: false,
};

const render = (status: DailyPublicationReportData) =>
  renderToStaticMarkup(React.createElement(DailyPublicationReport, { status }));

test('missing and null publication attempts do not show zero counters or erase historical projections', () => {
  for (const status of [history, { ...history, lastAttempt: null }]) {
    const html = render(status);
    assert.match(html, /FREE zapisa: 3/);
    assert.match(html, /Poslednja zabeležena automatska objava:/);
    assert.match(html, /09:44/);
    assert.match(html, /Nema zabeleženog pokušaja/);
    assert.doesNotMatch(html, /Pronađeni mečevi/);
  }
});

test('records zero as a real number and describes the reason in Serbian', () => {
  const html = render({
    ...history,
    lastAttempt: {
      at: '2026-12-03T08:30:00Z', outcome: 'no_candidates', scanCompleted: true,
      fixtures: 8, upcoming: 6, candidates: 0, withOdds: 2, groundedCandidates: 0, predictionsChecked: 1, openFree: 3, openVip: 2, savedFree: 0, savedVip: 0,
    },
  });
  assert.match(html, /Nema odgovarajućih kandidata za preostala mesta · .*09:30/);
  assert.match(html, /Pronađeni mečevi<\/dt><dd>8/);
  assert.match(html, /Mečevi kandidati<\/dt><dd>0/);
  assert.match(html, /FREE \/ VIP\)<\/dt><dd>3 \/ 2/);
  assert.match(html, /Objavljeni tipovi \(FREE \/ VIP\)<\/dt><dd>0 \/ 0/);
});

test('does not display inferred zeroes when an attempt stopped before inspecting candidates', () => {
  const html = render({
    ...history,
    lastAttempt: {
      at: '2026-12-03T08:30:00Z', outcome: 'budget', scanCompleted: false, fixtures: 0, upcoming: 0, candidates: 0,
      withOdds: 0, groundedCandidates: 0, predictionsChecked: 0, openFree: 0, openVip: 0, savedFree: 0, savedVip: 0,
    },
  });
  assert.match(html, /Dostignuto je vremensko ograničenje/);
  assert.match(html, /Nema potvrđenih brojki o pregledu kandidata/);
  assert.doesNotMatch(html, /Pronađeni mečevi/);
});
