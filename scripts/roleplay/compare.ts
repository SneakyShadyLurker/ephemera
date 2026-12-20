import { countMessage, countText } from "../../apps/server/src/tokens.ts";
import { assemblePrompt, flatten } from "../../packages/core/src/prompt/assemble.ts";
import {
  CHECK_IDS,
  FIXTURE_IDS,
  type FixtureId,
  fixture,
  type Layout,
  loreFixture,
  score,
  type Variant,
} from "./fixtures.ts";
import {
  aggregate,
  callBudget,
  callKey,
  chosenFixtures,
  DEFAULT_RUN_OPTIONS,
  estimate,
  type Observation,
  parseFlags,
  Refusal,
  type RunDependencies,
  type RunOptions,
  reportBase,
  request,
  runCli,
  upstreamEndpoint,
  type WireMessage,
} from "./transport.ts";

export { type ComparisonFetch, numericUsage, usageTotals } from "./transport.ts";

type Arm = Variant | "with-cast" | "without-cast";
const CAST_FIXTURES: FixtureId[] = [
  "developments",
  "agency-injury",
  "cast-recall",
  "hidden-fact",
  "knowledge-two",
];
const LAYOUTS: Layout[] = ["current-layout", "tail-layout"];

interface ComparisonOptions extends RunOptions {
  comparison: "reminder" | "cast";
  fixtures: FixtureId[];
}

/** The reminder comparison alone includes the four cache-experiment calls. */
const planned = (options: ComparisonOptions): number =>
  options.repetitions * options.fixtures.length * 2 + (options.comparison === "cast" ? 0 : 4);

function probe(id: FixtureId, variant: Arm) {
  if (variant === "current" || variant === "concise") return messages(fixture(id, variant));
  const input = fixture(id, "current");
  if (id === "cast-recall") {
    input.history = input.history.map((turn) =>
      turn.role !== "user"
        ? turn
        : {
            ...turn,
            content:
              "Mara, what colour are Ilse's eyes? What is unusual about Tobin's eyes? And what colour were Pavel's eyes when you saw him last?",
          },
    );
  }
  if (variant === "without-cast") delete input.cast;
  return messages(input);
}

/**
 * No flag reads config or writes anything. Repetitions 3 exceeds the full
 * matrix's 32-call ceiling; `--fixtures` narrows the matrix, so a few
 * fixtures can run three times.
 */
export function parseOptions(args: string[]): ComparisonOptions {
  const options: ComparisonOptions = {
    ...DEFAULT_RUN_OPTIONS,
    maxCalls: 32,
    outputCap: 1536,
    settings: { reasoning: "low", temperature: 1, topP: 0.95 },
    comparison: "reminder",
    fixtures: [...FIXTURE_IDS],
  };
  let fixtures: string | undefined;
  parseFlags(args, options, 32, (flag, value) => {
    if (flag === "--comparison") {
      if (value !== "cast" && value !== "reminder") throw new Refusal("invalid_arguments");
      options.comparison = value;
      return true;
    }
    if (flag === "--fixtures") {
      fixtures = value;
      return true;
    }
    if (flag !== "--output-cap") return false;
    const number = Number(value);
    if (number !== 1536 && number !== 2048) throw new Refusal("invalid_bounds");
    options.outputCap = number;
    return true;
  });
  const allowed = options.comparison === "cast" ? CAST_FIXTURES : FIXTURE_IDS;
  options.fixtures = fixtures === undefined ? [...allowed] : chosenFixtures(fixtures, allowed);
  if (planned(options) > options.maxCalls) throw new Refusal("call_budget_exceeded");
  return options;
}

export function messages(input: Parameters<typeof assemblePrompt>[0]): WireMessage[] {
  return flatten(assemblePrompt(input)).map(({ role, content }) => ({ role, content }));
}

/** Local whole-message and partial-text estimate only. It does not measure a provider cache. */
export function estimatedPrefix(before: WireMessage[], after: WireMessage[]) {
  let wholeMessages = 0;
  let tokens = 0;
  for (let at = 0; at < Math.min(before.length, after.length); at++) {
    const a = before[at];
    const b = after[at];
    if (a === undefined || b === undefined || a.role !== b.role) break;
    if (a.content === b.content) {
      wholeMessages++;
      tokens += countMessage(b);
      continue;
    }
    let chars = 0;
    while (
      chars < a.content.length &&
      chars < b.content.length &&
      a.content[chars] === b.content[chars]
    )
      chars++;
    tokens += countText(b.content.slice(0, chars));
    break;
  }
  return { wholeMessages, estimatedTokens: tokens };
}

/** One call; inline reasoning is deliberately unscored, rather than treating its facts as answer text. */
async function infer(
  ...input: Parameters<typeof request>
): Promise<{ observation: Observation; text?: string }> {
  const result = await request(...input);
  if (result.text === undefined || !/^\s*<think>/i.test(result.text)) return result;
  return {
    observation: {
      ...result.observation,
      outcome: "unsupported",
      code: "inline_reasoning_unscored",
    },
  };
}

/**
 * Machine report v1: diagnostics/cacheDiagnostics contain local estimates only.
 * fixtures[].variants contains check pass/fail/unscored counts; variants contains
 * narration totals. cacheExperiment has separate layout totals and two steps.
 * cacheKeys says whether each scored call had a key of its own (`--spread`).
 * Usage totals are null unless every attempted call reported that raw numeric
 * field; reportedCalls records coverage. Outcome counts include unscored calls.
 * regressions counts paired current-pass/candidate-fail checks, never a ranking.
 * No prompts, output samples, reasoning, credentials or paths escape.
 */
export async function runComparison(args: string[], dependencies: RunDependencies = {}) {
  let options: ComparisonOptions;
  try {
    options = parseOptions(args);
  } catch (error) {
    return { version: 1, code: error instanceof Refusal ? error.code : "invalid_arguments" };
  }
  const plannedCalls = planned(options);
  const cast = options.comparison === "cast";
  const variants: [Arm, Arm] = cast ? ["with-cast", "without-cast"] : ["current", "concise"];
  const layouts = cast ? [] : LAYOUTS;
  const checks = (id: FixtureId): readonly string[] =>
    cast && id === "cast-recall" ? [...CHECK_IDS[id], "away-minor"] : CHECK_IDS[id];
  const diagnostics = options.fixtures.map((id) => {
    const first = probe(id, variants[0]);
    const second = probe(id, variants[1]);
    return {
      fixture: id,
      ...(cast
        ? {
            withCastEstimatedPromptTokens: estimate(first),
            withoutCastEstimatedPromptTokens: estimate(second),
          }
        : {
            currentEstimatedPromptTokens: estimate(first),
            conciseEstimatedPromptTokens: estimate(second),
          }),
      estimatedCommonPrefix: estimatedPrefix(first, second),
    };
  });
  const cacheDiagnostics = layouts.map((layout) => {
    const first = messages(loreFixture(layout, "Harbor"));
    const second = messages(loreFixture(layout, "Market"));
    return {
      layout,
      firstEstimatedPromptTokens: estimate(first),
      secondEstimatedPromptTokens: estimate(second),
      estimatedCommonPrefix: estimatedPrefix(first, second),
    };
  });
  const base = {
    ...reportBase(options, plannedCalls),
    comparison: options.comparison,
    scoring: "bounded_heuristics_not_immersion_proof",
    prefix: "local_estimate_not_provider_cache",
    layout: cast ? "unchanged" : "experiment_changes_authored_placement_semantics",
    diagnostics,
    cacheDiagnostics,
  };
  if (!options.live) return { ...base, code: "offline", calls: 0, quality: "not_run" };
  const upstream = upstreamEndpoint(dependencies.env ?? process.env);
  if ("code" in upstream) return { ...base, code: upstream.code, calls: 0, quality: "not_run" };
  const { endpoint, apiKey } = upstream;
  const budget = callBudget(options.maxCalls, options.deadlineMs);
  const rows: { id: FixtureId; variant: Arm; repetition: number; observation: Observation }[] = [];
  const cacheRows: { layout: Layout; step: number; observation: Observation }[] = [];
  const rootKey = crypto.randomUUID();
  const call = async (wire: WireMessage[], key: string) => {
    if (!budget.take()) return undefined;
    return infer(
      wire,
      key,
      options,
      endpoint,
      apiKey,
      dependencies.fetch ?? globalThis.fetch,
      budget.signal,
    );
  };
  try {
    for (let repetition = 0; repetition < options.repetitions; repetition++) {
      for (const [index, id] of options.fixtures.entries()) {
        // Alternate the first variant across fixtures and repetitions.
        for (const variant of (repetition + index) % 2 === 0 ? variants : [...variants].reverse()) {
          const result = await call(
            probe(id, variant),
            callKey(options, `${rootKey}-${id}-${variant}`),
          );
          if (result === undefined) continue;
          if (result.text !== undefined) {
            result.observation.checks = score(id, result.text);
            if (cast && id === "cast-recall")
              result.observation.checks["away-minor"] =
                /\b(?:Pavel\b[^.,;!?\n]{0,60}\bblue|blue\b[^.,;!?\n]{0,60}\bPavel)\b/i.test(
                  result.text,
                );
          }
          rows.push({ id, variant, repetition, observation: result.observation });
        }
      }
    }
    // Interleave layouts; only the pair within a layout shares an affinity key, under `--spread`
    // too: the pair measures the provider's cache, which a fresh key per call would defeat.
    for (const [step, place] of (["Harbor", "Market"] as const).entries()) {
      for (const layout of layouts) {
        const result = await call(messages(loreFixture(layout, place)), `${rootKey}-${layout}`);
        if (result !== undefined)
          cacheRows.push({ layout, step: step + 1, observation: result.observation });
      }
    }
  } finally {
    budget.close();
  }
  const regressions = options.fixtures.flatMap((id) =>
    checks(id).flatMap((check) => {
      let losses = 0;
      for (let repetition = 0; repetition < options.repetitions; repetition++) {
        const baseline = rows.find(
          (row) => row.id === id && row.repetition === repetition && row.variant === variants[0],
        );
        const candidate = rows.find(
          (row) => row.id === id && row.repetition === repetition && row.variant === variants[1],
        );
        if (
          baseline?.observation.checks?.[check] === true &&
          candidate?.observation.checks?.[check] === false
        )
          losses++;
      }
      return losses > 0 ? [{ fixture: id, check, losses }] : [];
    }),
  );
  const calls = budget.calls;
  const incomplete =
    calls !== plannedCalls ||
    rows.some((row) => row.observation.outcome !== "completed") ||
    cacheRows.some((row) => row.observation.outcome !== "completed");
  return {
    ...base,
    code: budget.signal.aborted ? "overall_deadline" : "finished",
    calls,
    unattemptedCalls: plannedCalls - calls,
    // Losing facts when the cast is removed is evidence of its contribution.
    quality:
      !cast && regressions.length > 0
        ? "regression"
        : incomplete
          ? "incomplete"
          : cast
            ? "measured"
            : "no_checked_regression",
    regressions,
    fixtures: options.fixtures.map((id) => ({
      fixture: id,
      variants: Object.fromEntries(
        variants.map((variant) => [
          variant,
          aggregate(
            rows
              .filter((row) => row.id === id && row.variant === variant)
              .map((row) => row.observation),
            checks(id),
          ),
        ]),
      ),
    })),
    variants: Object.fromEntries(
      variants.map((variant) => [
        variant,
        aggregate(rows.filter((row) => row.variant === variant).map((row) => row.observation)),
      ]),
    ),
    cacheExperiment: layouts.map((layout) => ({
      layout,
      ...aggregate(cacheRows.filter((row) => row.layout === layout).map((row) => row.observation)),
      steps: cacheRows
        .filter((row) => row.layout === layout)
        .map((row) => ({ step: row.step, ...aggregate([row.observation]) })),
    })),
  };
}

/** Explicit entry for Bun.build(write:false) bundles piped to `bun -`; no import.meta assumption. */
export async function comparisonMain(args = process.argv.slice(2)): Promise<void> {
  await runCli(
    () => parseOptions(args).deadlineMs,
    () => runComparison(args),
    (report) =>
      "code" in report &&
      ["offline", "finished"].includes(report.code) &&
      !("quality" in report && ["regression", "incomplete"].includes(report.quality)),
    "comparison_failed",
  );
}

// Bun folds import.meta.main into a bundle's entry. Do not auto-run imported code on stdin.
if (import.meta.main && /(?:^|[/\\])compare\.ts$/.test(Bun.main)) await comparisonMain();
