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

export type CollectorRunOutcome = 'dry-run-ready' | 'dry-run-blocked' | 'blocked' | 'already-verified' | 'written-complete' | 'written-partial' | 'failed';

export function publicCollectorRunSummary(run: {
  mode: CollectorRunMode;
  outcome: CollectorRunOutcome;
  candidateMatches?: number;
}) {
  const eligible = run.outcome === 'dry-run-ready' ? 'da (bez upisa)' : ['written-complete', 'written-partial'].includes(run.outcome) ? 'da' : ['dry-run-blocked', 'blocked'].includes(run.outcome) ? 'ne' : 'nije primenljivo';
  const write = ['written-complete', 'written-partial'].includes(run.outcome) ? 'potvrđen čitanjem' : run.outcome === 'failed' ? 'nije potvrđen' : 'nije izvršen u ovom pokušaju';
  return [
    '### Javni fudbalski podaci',
    '',
    `- Režim: \`${run.mode}\``,
    `- Ishod: \`${run.outcome}\``,
    `- Prošao kontrolu izvora: ${eligible}`,
    `- Kandidati za slanje: ${run.candidateMatches ?? 'nije provereno'}`,
    `- Turso upis: ${write}`,
    '',
  ].join('\n');
}
