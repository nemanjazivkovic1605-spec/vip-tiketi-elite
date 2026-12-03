import { MatchStatus } from '../../src/types.js';
import type { PublicFootballPageData, PublicMatch } from '../../src/types/publicFootball.js';
import { sameDayFixture, type PublicDay, type PublicDayMatch } from '../footballProviders/publicDayFeeds.js';
import type { FinderSchedule } from './finderSchedule.js';
import { localDate } from '../sportsApi.js';

export type DailySupplement = {
  fixtures: PublicDayMatch[];
  results: PublicDayMatch[];
  supersededUpcoming: ReadonlySet<string>;
  schedule?: FinderSchedule;
};

const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Belgrade', hour: '2-digit', minute: '2-digit' });
const storedFixture = (row: PublicMatch): PublicDayMatch => ({
  id: row.id, date: row.date, time: row.time || '', league: row.league.name, homeTeam: row.homeTeam, awayTeam: row.awayTeam,
  status: row.status === 'finished' ? MatchStatus.FINISHED : row.status === 'live' ? MatchStatus.LIVE : MatchStatus.SCHEDULED,
});

// Supplement only this rendered local calendar day. Never put proprietary or
// fixture-only rows in the archive, public JSON, inference or historical stats.
export function dailySupplement(page: PublicFootballPageData, live: PublicDay | undefined,
  additionalSchedule: FinderSchedule | undefined, now: Date): DailySupplement {
  const archiveFixtures = page.rows.map(row => storedFixture(row.match));
  const archiveResults = page.results.map(storedFixture);
  const archive = [...archiveFixtures, ...archiveResults];
  const selected = live?.matches.filter(row => row.date === page.today) || [];
  const final = selected.filter(row => row.status === MatchStatus.FINISHED && row.score);
  const supersededUpcoming = new Set(archiveFixtures.filter(row => final.some(match => sameDayFixture(row, match))).map(row => row.id));
  const fixtures = selected.filter(row => (row.status === MatchStatus.LIVE || row.status === MatchStatus.SCHEDULED
    && (row.date !== localDate(now) || row.time > time.format(now))) && !archive.some(known => sameDayFixture(row, known))).slice(0, 30);
  // A confirmed FT can supersede a merely upcoming archive row, but it must
  // not replace a recorded historical result or contribute to its aggregates.
  const results = final.filter(row => !archiveResults.some(known => sameDayFixture(row, known))).slice(0, 30);
  const connected = [...archive, ...fixtures, ...results];
  const schedule = additionalSchedule?.rows.filter((row, index) => row.date === page.today && !connected.some(match => sameDayFixture(match, {
    id: 'supplemental-schedule:' + index, date: row.date, time: row.time, league: row.league, homeTeam: row.home, awayTeam: row.away,
    status: MatchStatus.SCHEDULED,
  })));
  return { fixtures, results, supersededUpcoming, ...(schedule?.length ? { schedule: { total: schedule.length, rows: schedule } } : {}) };
}

// A shared cache must never present yesterday under a moving "today" URL.
export function dailyPageCacheControl(now: Date) {
  return localDate(now) === localDate(new Date(now.getTime() + 120_000))
    ? 'public, max-age=0, s-maxage=90' : 'no-store';
}
