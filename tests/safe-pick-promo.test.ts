import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { DailyPickCard, TopNoticeBar } from '../src/components/home/HomeLandingComponents.tsx';
import { SINGLE_TICKET_PRODUCTS } from '../src/utils/ticketPurchases.ts';

test('Safe Pick card advertises the free promotion and links directly to public tips', () => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(DailyPickCard, {
      title: 'Safe pick',
      description: 'Stabilniji predlog sa fokusom na veću prolaznost.',
      price: 'PROMO BESPLATNO',
      tone: 'safe',
      features: ['Dubl: 2 utakmice'],
      buttonLabel: 'Pogledaj Safe Pick',
      target: '/tickets?active=1&category=safe_pick',
    }),
  ));

  assert.match(html, /PROMO BESPLATNO/);
  assert.match(html, /text-green-400/);
  assert.match(html, /href="\/tickets\?active=1&amp;category=safe_pick"/);
  assert.doesNotMatch(html, /10€|Kupi pick/);
});

test('Safe Pick ticker uses the free promo label instead of advertising its saved price', () => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(TopNoticeBar, {
      latestMonthProfitUnits: null,
      latestMonthKey: null,
      roi: null,
      completedCount: null,
      hitRate: null,
    }),
  ));

  assert.match(html, /PROMO BESPLATNO/);
  assert.doesNotMatch(html, /SAFE PICK[^<]*10€/);
});

test('Safe Pick payment price remains stored at 10 EUR for later activation', () => {
  assert.equal(SINGLE_TICKET_PRODUCTS['safe-pick-day'].priceEur, 10);
});
