import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ResultsStatus } from '../src/pages/Results.js';

test('an unavailable archive renders a retry action independently of an empty filter', () => {
  const onRetry = () => {};
  const unavailable = renderToStaticMarkup(createElement(ResultsStatus, { loading: false, hasArchive: false, onRetry }));
  assert.match(unavailable, /role="alert"/);
  assert.match(unavailable, /Arhiva rezultata trenutno nije dostupna/);
  assert.match(unavailable, /<button[^>]*>Pokušaj ponovo<\/button>/);
  assert.doesNotMatch(unavailable, /Nema rezultata za izabrane filtere/);

  const empty = renderToStaticMarkup(createElement(ResultsStatus, { loading: false, hasArchive: true, onRetry }));
  assert.match(empty, /Nema rezultata za izabrane filtere/);
  assert.doesNotMatch(empty, /role="alert"|Pokušaj ponovo/);

  const loading = renderToStaticMarkup(createElement(ResultsStatus, { loading: true, hasArchive: false, onRetry }));
  assert.match(loading, /aria-label="Učitavanje rezultata"/);
  assert.doesNotMatch(loading, /role="alert"|Nema rezultata/);
});
