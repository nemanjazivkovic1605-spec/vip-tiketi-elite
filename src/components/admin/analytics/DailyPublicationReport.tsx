import React from 'react';

const outcomes = {
  published: 'Objavljeno',
  no_candidates: 'Nema odgovarajućih kandidata za preostala mesta',
  no_slots: 'Nema slobodnih mesta za automatsku objavu',
  budget: 'Dostignuto je vremensko ograničenje',
  error: 'Pokušaj objave nije uspeo',
  partial: 'Delimično objavljeno',
} as const;

const sourceLabels = {
  fixtures_unavailable: 'Deo izvora rasporeda nije odgovorio.',
  odds_unavailable: 'Deo izvora kvota nije odgovorio.',
  predictions_unavailable: 'Neke statističke prognoze nisu dostupne.',
  provider_limit: 'Dostignuto je ograničenje zahteva kod izvora podataka.',
  odds_not_configured: 'Rezervni izvor kvota nije podešen.',
} as const;

type Attempt = {
  at: string;
  outcome: keyof typeof outcomes;
  fixtures: number;
  upcoming: number;
  candidates: number;
  withOdds: number;
  groundedCandidates: number;
  predictionsChecked: number;
  scanCompleted: boolean;
  sourceIssues?: Array<keyof typeof sourceLabels>;
  openFree: number;
  openVip: number;
  savedFree: number;
  savedVip: number;
};

export type DailyPublicationReportData = {
  date: string;
  checkedAt: string;
  projectionCount: number;
  latestObservedPublishedAt: string | null;
  latestObservedAutomatedPublishedAt: string | null;
  truncated: boolean;
  lastAttempt?: Attempt | null;
};

const timeFormat = new Intl.DateTimeFormat('sr-Latn-RS', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Belgrade',
});

const formatTime = (value: string | null) => {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(time) ? timeFormat.format(time) : 'Nema potvrđenog vremena u pregledanim podacima';
};

export default function DailyPublicationReport({ status }: { status: DailyPublicationReportData }) {
  const attempt = status.lastAttempt;
  const slotsKnown = attempt && (attempt.openFree > 0 || attempt.openVip > 0
    || !['budget', 'error'].includes(attempt.outcome));
  const reason = attempt?.scanCompleted && ['no_candidates', 'partial'].includes(attempt.outcome)
    ? !attempt.fixtures ? 'Iz dostupnih izvora nije dobijen raspored za ovaj datum.'
      : !attempt.upcoming ? 'Nema mečeva koji još mogu da uđu u izbor.'
      : !attempt.withOdds ? 'Nije pronađena dovoljno sveža, proverena kvota.'
      : attempt.openVip > attempt.savedVip && !attempt.groundedCandidates
        ? 'Nijedan kandidat nema statističko obrazloženje za VIP objavu.'
        : !attempt.candidates ? 'Provereni mečevi nisu prošli kriterijume odabira.' : null
    : null;
  return (
    <>
      <p>Datum mečeva: {status.date} · FREE zapisa: {status.projectionCount}{status.truncated ? ' (parcijalni uzorak)' : ''}</p>
      <p>Poslednja zabeležena objava: {formatTime(status.latestObservedPublishedAt)}</p>
      <p>Poslednja zabeležena automatska objava: {formatTime(status.latestObservedAutomatedPublishedAt)}</p>
      <div className="mt-3 space-y-1 border-t border-white/15 pt-3">
        <h3 className="font-semibold">Poslednji zabeleženi pokušaj FREE/VIP objave</h3>
        {attempt ? (
          <>
            <p>{outcomes[attempt.outcome]} · {formatTime(attempt.at)}</p>
            {reason && <p>{reason}</p>}
            {Object.entries(sourceLabels).filter(([code]) => attempt.sourceIssues?.includes(code as keyof typeof sourceLabels))
              .map(([code, label]) => <p key={code}>{label}</p>)}
            {!attempt.scanCompleted && <p>Nema potvrđenih brojki o pregledu kandidata za ovaj pokušaj.</p>}
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
              {attempt.scanCompleted && (
                <>
                  <dt>Pronađeni mečevi</dt><dd>{attempt.fixtures}</dd>
                  <dt>Predstojeći mečevi</dt><dd>{attempt.upcoming}</dd>
                  <dt>Mečevi sa kvotama</dt><dd>{attempt.withOdds}</dd>
                  <dt>Proverene prognoze</dt><dd>{attempt.predictionsChecked}</dd>
                  <dt>Mečevi kandidati</dt><dd>{attempt.candidates}</dd>
                  <dt>Mečevi kandidati sa statističkim obrazloženjem</dt><dd>{attempt.groundedCandidates}</dd>
                </>
              )}
              {slotsKnown && <>
                <dt>Slobodna mesta pre upisa (FREE / VIP)</dt><dd>{attempt.openFree} / {attempt.openVip}</dd>
              </>}
              <dt>Objavljeni tipovi (FREE / VIP)</dt><dd>{attempt.savedFree} / {attempt.savedVip}</dd>
            </dl>
          </>
        ) : <p>Nema zabeleženog pokušaja za ovaj datum mečeva.</p>}
      </div>
      <p>Provereno: {formatTime(status.checkedAt)}</p>
    </>
  );
}
