export type CollectorRunMode = 'scheduled-write' | 'confirmed-write' | 'schedule-disabled' | 'manual-dry-run' | 'unsupported-event';

export function publicCollectorRunMode(
  eventName: string | undefined,
  manualConfirmation: string | undefined,
  dailyAutomationEnabled: string | undefined,
): CollectorRunMode {
  if (eventName === 'schedule') return dailyAutomationEnabled === 'true' ? 'scheduled-write' : 'schedule-disabled';
  if (eventName === 'workflow_dispatch') return manualConfirmation === 'true' ? 'confirmed-write' : 'manual-dry-run';
  return 'unsupported-event';
}

export type CollectorRunOutcome = 'dry-run-ready' | 'dry-run-blocked' | 'blocked' | 'already-verified' | 'verified-unchanged' | 'written-complete' | 'written-partial' | 'failed';

export type CollectorAccounting = {
  downloaded?: number;
  outsideWindow?: number;
  excludedByFreshness?: number;
  submitted?: number;
  created?: number;
  updated?: number;
  unchanged?: number;
  rejected?: number;
  skippedAtServer?: number;
  conflicts?: number;
  storedMatches?: number;
};

const storedOutcomes = ['written-complete', 'written-partial', 'verified-unchanged'];
export function publicCollectorRunSummary(run: {
  mode: CollectorRunMode;
  outcome: CollectorRunOutcome;
  candidateMatches?: number;
  accounting?: CollectorAccounting;
}) {
  const eligible = run.outcome === 'dry-run-ready' ? 'da (bez upisa)' : storedOutcomes.includes(run.outcome) ? 'da' : ['dry-run-blocked', 'blocked'].includes(run.outcome) ? 'ne' : 'nije primenljivo';
  const write = storedOutcomes.includes(run.outcome) ? 'potvrđen čitanjem' : run.outcome === 'failed' ? 'nije potvrđen' : 'nije izvršen u ovom pokušaju';
  const fields: [keyof CollectorAccounting, string][] = [
    ['downloaded', 'Preuzeto i parsirano iz izvora'], ['outsideWindow', 'Van prozora'],
    ['excludedByFreshness', 'Isključeno zbog svežine'], ['submitted', 'Poslato na upis'],
    ['created', 'Novi mečevi'], ['updated', 'Ažurirani mečevi'], ['unchanged', 'Nepromenjeni'],
    ['rejected', 'Odbačeni pri upisu'], ['skippedAtServer', 'Drugi preskočeni na serveru'], ['conflicts', 'Sukobi rezultata (postojeći rezultat zadržan)'],
    ['storedMatches', 'Ukupno potvrđenih redova u bazi'],
  ];
  const counters = fields.flatMap(([key, label]) => run.accounting?.[key] === undefined ? [] : [`- ${label}: ${run.accounting[key]}`]);
  return [
    '### Javni fudbalski podaci',
    '',
    `- Režim: \`${run.mode}\``,
    `- Ishod: \`${run.outcome}\``,
    `- Prošao kontrolu izvora: ${eligible}`,
    `- Kandidati za slanje: ${run.candidateMatches ?? 'nije provereno'}`,
    `- Turso upis: ${write}`,
    ...(run.outcome === 'verified-unchanged' ? ['- Upisao se samo status osvežavanja; nema novih ili izmenjenih utakmica.'] : []),
    ...counters,
    '',
  ].join('\n');
}
