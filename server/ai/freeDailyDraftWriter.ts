// Hosted Gemma 4 has no paid tier. Keep this separate from configurable manual Gemini models.
export const FREE_DAILY_DRAFT_MODEL = 'gemma-4-26b-a4b-it';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${FREE_DAILY_DRAFT_MODEL}:generateContent`;
const MAX_MS = 8_000;
const MAX_RESPONSE_BYTES = 12_000;

type DraftInput = {
  access: 'FREE' | 'VIP';
  homeTeam: string;
  awayTeam: string;
  market: string;
  groundedReasoning: string;
};
type Dependencies = { key?: string; fetch?: typeof fetch; timeoutMs?: number };
type DraftResult = { text: string; source: 'gemma' | 'grounded-template' };

export function resolveFreeDraftKey(env: NodeJS.ProcessEnv = process.env) {
  if (env.GEMMA_DRAFT_ENABLED === 'false') return '';
  // Authentication can use the app's existing Google key. It does not change the
  // single free-only model selected above or opt into a paid product.
  return env.GEMMA_DRAFT_API_KEY?.trim() || env.GEMINI_API_KEY?.trim() || '';
}

type Facts = {
  match: string;
  market: string;
  confidence: string;
  odds: string;
  evidence: 'provider' | 'first_half' | 'goals';
  goalTempo?: string;
};

// These are the only evidence sentences emitted by buildCandidates. Unknown/draft/manual
// text is not sent to the service. The runner must still pass only verified candidates.
function extractFacts(input: DraftInput): Facts | null {
  if (!['FREE', 'VIP'].includes(input.access)) return null;
  const { homeTeam, awayTeam, market, groundedReasoning } = input;
  const safeLabel = (label: string, max: number) => typeof label === 'string' && label === label.trim()
    && label.length > 0 && label.length <= max && /^[\p{L}\p{N} .'’&()+/-]+$/u.test(label)
    && !/(?:www\.|https?[:/])/i.test(label);
  if (!safeLabel(homeTeam, 100) || !safeLabel(awayTeam, 100) || !safeLabel(market, 140)
    || typeof groundedReasoning !== 'string' || groundedReasoning.length > 1_000) return null;
  const match = `${homeTeam} - ${awayTeam}`;
  const prefix = `Za mec ${match} izdvojen je tip ${market}, uz modelsku procenu `;
  if (!groundedReasoning.startsWith(prefix)) return null;
  const parts = /^(\d{1,3})%\. (.+) Dostupna kvota iznosi (\d{1,2}\.\d{2})\. Procena modela ne garantuje ishod; kvota se moze promeniti do pocetka utakmice\.$/
    .exec(groundedReasoning.slice(prefix.length));
  if (!parts || Number(parts[1]) < 55 || Number(parts[1]) > 100 || Number(parts[3]) <= 1) return null;
  const core = { match, market, confidence: parts[1], odds: parts[3] };
  if (parts[2] === 'Procena je zasnovana na prognozi sportskog modela.') return { ...core, evidence: 'provider' };
  if (parts[2] === 'Procena koristi stvarnu raspodelu golova u prvom poluvremenu oba tima.') return { ...core, evidence: 'first_half' };
  const goals = /^Procena koristi raspolozive proseke datih i primljenih golova oba tima, uz modelsku procenu tempa golova \((\d{1,2}\.\d{2})\)\.$/
    .exec(parts[2]);
  return goals ? { ...core, evidence: 'goals', goalTempo: goals[1] } : null;
}

type EditorialPlan = { opening: 'match' | 'market'; emphasis: 'evidence' | 'odds' };

function readPlan(value: string): EditorialPlan | null {
  if (value.length > 180) return null;
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const plan = parsed as Record<string, unknown>;
  if (Object.keys(plan).length !== 2 || !['match', 'market'].includes(plan.opening as string)
    || !['evidence', 'odds'].includes(plan.emphasis as string)) return null;
  return plan as EditorialPlan;
}

function renderPlan(access: DraftInput['access'], facts: Facts, plan: EditorialPlan): string {
  const opening = plan.opening === 'match'
    ? `Za meč ${facts.match} izdvojen je tip ${facts.market}; modelska procena je ${facts.confidence}%.`
    : `Tip za meč ${facts.match} je ${facts.market}. Model procenjuje verovatnoću tog ishoda na ${facts.confidence}%.`;
  const evidence = facts.evidence === 'provider' ? 'Procena se oslanja na prognozu sportskog modela.'
    : facts.evidence === 'first_half' ? 'Model koristi stvarnu raspodelu golova oba tima u prvom poluvremenu.'
      : `Model koristi dostupne proseke datih i primljenih golova oba tima. Procenjeni tempo golova iznosi ${facts.goalTempo}.`;
  const odds = `Zabeležena kvota iznosi ${facts.odds}.`;
  const note = 'Procena ne garantuje ishod, a kvota se može promeniti do početka meča.';
  const body = (plan.emphasis === 'evidence' ? [evidence, odds] : [odds, evidence]).join(' ');
  return [opening, body, note].join(access === 'VIP' ? '\n\n' : ' ');
}

export async function writeFreeDailyDraft(input: DraftInput, deps: Dependencies = {}): Promise<DraftResult> {
  const fallback: DraftResult = { text: typeof input.groundedReasoning === 'string' ? input.groundedReasoning.trim() : '', source: 'grounded-template' };
  const key = (deps.key ?? resolveFreeDraftKey()).trim();
  const facts = extractFacts(input);
  if (!key || !facts) return fallback;

  const controller = new AbortController();
  const timeoutMs = Math.max(1, Math.min(MAX_MS, Number.isFinite(deps.timeoutMs) ? Number(deps.timeoutMs) : MAX_MS));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const request = async (): Promise<DraftResult> => {
      const response = await (deps.fetch ?? fetch)(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        signal: controller.signal,
        redirect: 'error',
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'Ti si urednik sportskog nacrta. Odluči kako da se rasporede postojeće činjenice. Ne piši nove tvrdnje. Vrati isključivo JSON {"opening":"match" ili "market","emphasis":"evidence" ili "odds"} bez oznaka Markdown.' }] },
          // The model chooses presentation only; it never receives identities or the draft text.
          contents: [{ role: 'user', parts: [{ text: JSON.stringify({ audience: input.access, evidenceKind: facts.evidence, opening: ['match', 'market'], emphasis: ['evidence', 'odds'] }) }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 96, thinkingConfig: { thinkingLevel: 'MINIMAL' } },
        }),
      });
      if (!response.ok || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) return fallback;
      const raw = await response.text();
      if (Buffer.byteLength(raw, 'utf8') > MAX_RESPONSE_BYTES) return fallback;
      const payload = JSON.parse(raw);
      if (payload?.promptFeedback?.blockReason || !Array.isArray(payload?.candidates) || payload.candidates.length !== 1) return fallback;
      const candidate = payload.candidates[0];
      if (candidate?.finishReason !== 'STOP' || !Array.isArray(candidate?.content?.parts)) return fallback;
      const answer = candidate.content.parts.filter((part: { thought?: boolean }) => !part?.thought);
      if (answer.length !== 1 || typeof answer[0]?.text !== 'string') return fallback;
      const plan = readPlan(answer[0].text.trim());
      return plan ? { text: renderPlan(input.access, facts, plan), source: 'gemma' } : fallback;
    };
    return await Promise.race([
      new Promise<DraftResult>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(fallback); }, timeoutMs);
      }),
      request().catch(() => fallback),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
