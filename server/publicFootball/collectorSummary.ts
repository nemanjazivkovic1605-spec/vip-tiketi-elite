export type CollectorSummaryDataset = {
  name: string;
  state: string;
  records: number;
  reason?: string;
};

export type CollectorSummaryInput = {
  eventName: string;
  mode: 'dry-run' | 'write' | 'already-current';
  writeRequested: boolean;
  writeEnabled: boolean;
  writeGateReason?: string | null;
  sourceExclusions?: string[];
  freshness: {
    freshestFinishedDate: string | null;
    freshnessDays: number | null;
    recentFinishedMatches: number;
    lookaheadFixtures: number;
  } | null;
  freshnessError?: string | null;
  datasets: CollectorSummaryDataset[];
  providerRequests?: Record<string, number>;
  transmittedMatches: number;
  payloadBytes: number;
  result?: Record<string, unknown> | null;
};

const safe = (value: unknown) => String(value ?? '').replace(/[|\r\n]/g, ' ').slice(0, 240);

export function formatCollectorJobSummary(input: CollectorSummaryInput) {
  const freshness = input.freshnessError
    ? `**Blocked:** ${safe(input.freshnessError)}`
    : input.freshness
      ? `Eligible — latest FT ${safe(input.freshness.freshestFinishedDate)}, ${input.freshness.freshnessDays} day(s) old; ${input.freshness.recentFinishedMatches} fresh finished result(s), ${input.freshness.lookaheadFixtures} upcoming fixture(s).`
      : 'Not checked.';
  const writeState = input.mode === 'already-current'
    ? 'No write needed; today’s snapshot was already verified.'
    : input.mode === 'write'
      ? input.result
        ? 'Write completed; verify receipt and record counts below.'
        : input.freshnessError
          ? 'Write blocked by the freshness gate; no write attempted.'
          : 'Write requested.'
      : !input.writeRequested
        ? `**Dry-run:** ${safe(input.writeGateReason || 'Writes are not enabled for this run.')}; no write attempted.`
        : !input.writeEnabled
          ? `**Blocked:** ${safe(input.writeGateReason || 'A write configuration gate is not satisfied.')}`
          : input.freshnessError
            ? 'No write attempted; the freshness gate rejected this data.'
            : 'Dry-run only; data is eligible, but no write was attempted.';
  const snapshotWrites = input.result && (input.result as any).snapshotWrite?.verified === true ? 1 : 0;
  const datasetRows = input.datasets.length
    ? input.datasets.map(dataset => `| ${safe(dataset.name)} | ${safe(dataset.state)} | ${dataset.records} | ${safe(dataset.reason || '')} |`).join('\n')
    : '| — | no datasets | 0 | — |';
  const requestRows = Object.entries(input.providerRequests || {}).map(([host, count]) => `- ${safe(host)}: ${count}`).join('\n') || '- none';
  const exclusionRows = input.sourceExclusions?.length ? input.sourceExclusions.map(reason => `- ${safe(reason)}`).join('\n') : '- none';
  const result = input.result ? `\n\n### Write receipt\n\n` + Object.entries(input.result).filter(([key]) => !/token|secret|auth|credential/i.test(key))
    .map(([key, value]) => `- ${safe(key)}: ${safe(typeof value === 'object' ? JSON.stringify(value) : value)}`).join('\n') : '';
  return [
    '## Public football collector',
    '',
    `- Run mode: **${input.mode}** (${input.eventName}).`,
    `- Freshness: ${freshness}`,
    `- Write state: ${writeState}`,
    `- Snapshot writes: ${snapshotWrites} (verified receipts only).`,
    `- Payload: ${input.transmittedMatches} match(es), ${input.payloadBytes} bytes.`,
    '',
    '| Dataset | State | Records | Note |',
    '| --- | --- | ---: | --- |',
    datasetRows,
    '',
    '### Source exclusions',
    '',
    exclusionRows,
    '',
    '### Provider requests',
    '',
    requestRows,
    result,
  ].join('\n');
}
