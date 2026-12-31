import { createHash } from "node:crypto";
import {
  type CallAccounting,
  type CastSheet,
  type CastSheetEntry,
  type CharacterCard,
  canShowCastFigure,
  cardHasFigures,
  castFingerprintInput,
  castKey,
  duplicateExtractedNames,
  FIGURE_PROFILE_VERSION,
  type FigureAnalyzeRequest,
  type FigureExtractSubject,
  type FigureProfile,
  type FigureRefusal,
  type FigureSubjectProfile,
  figureAgeConflict,
  figureAnalyzeRequestSchema,
  figureCardAppearance,
  figureExtractAnswerSchema,
  figureExtractInstructions,
  figureExtractMessage,
  figureSource,
  figureSubjectPatchRequestSchema,
  figureSubjectSeed,
  hasFigureExtraction,
  matchExtractedSubjects,
  mergeUserOverrides,
  notebookFigureChanges,
  readFigureModelAnswer,
  rebindProfileToSheet,
  reconcilePriorSubjects,
  remapJobExtractions,
  resolveFigureSubject,
  subjectAppearanceKey,
} from "@ephemera/core";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { boundedBody, requestLifetime, untilAborted } from "./lifetime.ts";
import { errorClass } from "./log.ts";
import {
  type ObjectCallTarget,
  objectCaller,
  objectCallTarget,
  roomFor,
  withinMacros,
} from "./object-call.ts";
import type { UserInstance } from "./persistence/store.ts";
import {
  COMMON_REFUSAL_STATUSES,
  characterParam,
  conflict,
  invalid,
  MAX_JSON_BYTES,
  notFound,
  type RefusalStatuses,
  refusedBeforeCall,
} from "./routes.ts";
import { streamedJson, streamSignal } from "./streams.ts";
import { type ModelRouteDeps, refusalBody } from "./upstream.ts";
import { callRecorder, emptyAccounting } from "./usage.ts";
import { logFlushError, perUserMap, type UserEnv } from "./user.ts";

/*
 * Persisted per-character 3D anatomical profiles (PRINCIPLES.md 1): derived
 * solely from the saved card and its current cast sheet, never from chat text.
 * Extracted once lazily on demand and stored encrypted per user; subsequent
 * visits spend zero tokens and preserve stable seeds and user overrides.
 */

type Refused = { ok: false; error: FigureRefusal; retryAfterS?: number };
type AnalyzeOutcome = ({ ok: true; profile: FigureProfile | null } | Refused) & {
  accounting?: CallAccounting;
};

interface ExtractionSource {
  sheet: CastSheet;
  appearanceHash: string;
  pending: ReadonlySet<string>;
}

const needsAgeReading = (entry: CastSheetEntry, pending: ReadonlySet<string>) =>
  pending.has(entry.id) || !canShowCastFigure(entry);

/** Coalesce only calls for the same card, cast revision, appearance and names. */
const jobsOf = perUserMap<{ seq: number; outcome: Promise<AnalyzeOutcome> }>();
/** Reference-counted per-user sequence state keyed by `${characterId}:${appearanceHash}`; deleted once active reaches 0. */
interface ExtractSeqState {
  next: number;
  committed: number;
  active: number;
}
const seqOf = perUserMap<ExtractSeqState>();
const ABORTED = { ok: false, error: "aborted" } as const;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const isCurrentSheet = (sheet: CastSheet, card: CharacterCard) =>
  sheet.fingerprint === sha256(castFingerprintInput(card));

// An incompatible measurement invalidates the fit for this particular
// reading. Keep the subjects (including edits and portrait coefficients)
// intact for reconciliation after a new reading. Domain separation keeps
// this digest distinct from the digest of any usable set of measurements.
const incompatibleFit = (sheet: CastSheet) =>
  sha256(JSON.stringify(["figure.age", sheet.fingerprint, sheet.revision]));

const subjectParams = zValidator(
  "param",
  z.object({ characterId: z.uuid(), subjectId: z.uuid() }),
  invalid,
);

const REFUSAL_STATUSES = {
  ...COMMON_REFUSAL_STATUSES,
  not_found: 404,
  cast_missing: 409,
  figure_failed: 409,
  figure_age_conflict: 409,
} as const satisfies RefusalStatuses<FigureRefusal>;

export function createFigureApi(deps: ModelRouteDeps) {
  const { log, catalog, upstream } = deps;
  const objectCall = objectCaller({ log, upstream });
  const lifetime = requestLifetime(deps.requestTimeoutMs, deps.onStreamingRequest);

  const failed =
    (model: string) =>
    (error: unknown): Refused => {
      log.error({ event: "figure.extract.error", model, errorClass: errorClass(error) });
      return { ok: false, error: "figure_failed" };
    };

  /** Match saved identities against the whole sheet before selecting visible people. */
  const currentAppearance = (user: UserInstance, characterId: string, card: CharacterCard) => {
    if (!cardHasFigures(card.tags)) return null;
    const sheet = user.stores.castSheets.get(characterId);
    if (sheet === null || !isCurrentSheet(sheet, card)) return null;
    const stored = user.stores.figureProfiles.get(characterId);
    const source = figureSource(
      sheet.entries,
      card.tags,
      figureCardAppearance(card, sheet.entries),
      stored?.appearanceHash,
    );
    // A repeated year or an old fitted age can be measured, but cannot
    // open the Studio or be edited before that measurement succeeds.
    const matched =
      source.matches && stored ? reconcilePriorSubjects(sheet.entries, stored.subjects, true) : [];
    const visible = new Set<string>();
    const pending = new Set<string>();
    for (const [i, entry] of sheet.entries.entries()) {
      if (
        canShowCastFigure(entry, {
          fingerprint: sheet.fingerprint,
          extracted: matched[i]?.extracted,
        })
      )
        visible.add(entry.id);
      else if (figureAgeConflict(entry) === undefined) pending.add(entry.id);
    }
    if (!visible.size && !pending.size) return null;
    return {
      sheet,
      stored,
      visible,
      pending,
      complete: visible.size + pending.size === sheet.entries.length,
      ageConflict: stored?.appearanceHash === incompatibleFit(sheet),
      // Read only when returning the view. Neither the extraction job nor
      // the persisted profile takes any of the character's notebook.
      memoryView: () => {
        const state = user.stores.memory.state(characterId);
        if (!state || !visible.size) return {};
        const changes = state.enabled
          ? notebookFigureChanges(sheet.entries, state.notebook).filter(({ id }) => visible.has(id))
          : [];
        return { memory: { revision: state.revision, sheetRevision: sheet.revision, changes } };
      },
      ...source,
    };
  };

  /**
   * Builds the public profile view; when `profile` matches the current sheet's
   * appearance hash (including unchanged legacy v1 rows), rebinds subject UUIDs/names
   * one-to-one so cast rereads keep saved seeds, extractions, and user locks intact without another LLM call.
   */
  const profileView = (
    profile: FigureProfile | null,
    appearance: ReturnType<typeof currentAppearance>,
  ) => {
    if (appearance === null) return { profile: null, current: false, appearanceHash: null };
    if (appearance.ageConflict) {
      return {
        profile: null,
        current: false,
        appearanceHash: null,
        ageConflictRevision: appearance.sheet.revision,
      };
    }
    const current =
      profile !== null &&
      (profile.appearanceHash === appearance.appearanceHash ||
        (appearance.matches && profile.appearanceHash === appearance.stored?.appearanceHash));
    let entries = appearance.sheet.entries;
    if (
      profile &&
      (appearance.visible.size !== entries.length ||
        (current && entries.length !== profile.subjects.length))
    ) {
      // Match everyone first, then upgrade only visible matches. A first
      // edit in a mixed cast can leave a partial row after a reread.
      const matched = reconcilePriorSubjects(entries, profile.subjects, current);
      const selected = entries.flatMap((entry, i) => {
        const prior = matched[i];
        return prior && appearance.visible.has(entry.id)
          ? [{ entry, subject: { ...prior, id: entry.id, name: entry.anchor.name } }]
          : [];
      });
      entries = selected.map(({ entry }) => entry);
      profile = { ...profile, subjects: selected.map(({ subject }) => subject) };
    }
    const rebound =
      current && profile !== null
        ? rebindProfileToSheet(profile, entries, appearance.appearanceHash, appearance)
        : undefined;
    return {
      profile: rebound?.profile ?? profile,
      ...(rebound?.changed && appearance.complete && !appearance.pending.size
        ? { needsSave: true }
        : {}),
      current,
      appearanceHash: appearance.appearanceHash,
      ...appearance.memoryView(),
      ...(appearance.pending.size ? { pendingAgeIds: [...appearance.pending] } : {}),
    };
  };

  const reserveSeq = (user: UserInstance, hashKey: string) => {
    const map = seqOf(user);
    let state = map.get(hashKey);
    if (state === undefined) {
      state = { next: 0, committed: 0, active: 0 };
      map.set(hashKey, state);
    }
    state.next += 1;
    state.active += 1;
    return { seq: state.next, state };
  };

  const releaseSeq = (user: UserInstance, hashKey: string, state: ExtractSeqState) => {
    state.active -= 1;
    const map = seqOf(user);
    if (state.active <= 0 && map.get(hashKey) === state) {
      map.delete(hashKey);
    }
  };

  const evictSupersededJobs = (user: UserInstance, hashKey: string, committed: number) => {
    const jobs = jobsOf(user);
    const prefix = `${hashKey}:`;
    for (const [key, entry] of jobs) {
      if (key.startsWith(prefix) && entry.seq < committed) jobs.delete(key);
    }
  };

  const activeJob = (user: UserInstance, hashKey: string, jobKey: string) => {
    const jobs = jobsOf(user);
    const running = jobs.get(jobKey);
    if (running === undefined) return undefined;
    const committed = seqOf(user).get(hashKey)?.committed ?? 0;
    if (running.seq < committed) {
      jobs.delete(jobKey);
      return undefined;
    }
    return running.outcome;
  };

  const supersedeInFlight = (user: UserInstance, hashKey: string) => {
    const state = seqOf(user).get(hashKey);
    if (state === undefined) return;
    state.next += 1;
    state.committed = Math.max(state.committed, state.next);
    evictSupersededJobs(user, hashKey, state.committed);
  };

  function startExtractJob(
    user: UserInstance,
    characterId: string,
    job: ExtractionSource & {
      jobKey: string;
      hashKey: string;
      seq: number;
      seqState: ExtractSeqState;
      call: ObjectCallTarget;
      instructions: string;
      message: string;
      room: number;
      force: boolean;
    },
  ): Promise<AnalyzeOutcome> {
    const jobs = jobsOf(user);
    const { call, jobKey, hashKey, seq, seqState } = job;
    const recorder = callRecorder();
    user.enter();
    const work = async (): Promise<AnalyzeOutcome> => {
      const answered = await objectCall(call, {
        event: "figure.extract",
        instructions: job.instructions,
        message: job.message,
        room: job.room,
        // A conflict is a final answer. Never ask for a retry that could obscure it.
        schema: figureExtractAnswerSchema.nullable(),
        clamp: (value) => readFigureModelAnswer(value, job.sheet.entries),
        correct: (value) => {
          if (value === null) return null;
          const dups = duplicateExtractedNames(value.subjects);
          const matched = matchExtractedSubjects(job.sheet.entries, value.subjects);
          const missing = job.sheet.entries
            .filter((_, i) => matched[i] === undefined)
            .map((e) => e.anchor.name);
          const missingAges = job.sheet.entries
            .filter(
              (entry, i) =>
                matched[i] && matched[i]?.age === undefined && needsAgeReading(entry, job.pending),
            )
            .map((entry) => entry.anchor.name);
          const issues: string[] = [];
          if (dups.length > 0) {
            issues.push(`duplicate subject(s): ${dups.join(", ")}`);
          }
          if (missing.length > 0) {
            issues.push(`omitted or unmatched subject(s): ${missing.join(", ")}`);
          }
          if (missingAges.length > 0) {
            issues.push(
              `missing apparent age in years from the card for ${missingAges.join(", ")}`,
            );
          }
          if (!issues.length) return null;
          return `Your answer had ${issues.join("; ")}. Return exactly one entry for each subject in the cast list.`;
        },
        failure: "figure_failed",
        signal: AbortSignal.timeout(deps.requestTimeoutMs),
        recorder,
      });
      if (!answered.ok) return answered;
      const nowCard = user.stores.characters.get(characterId)?.card;
      if (nowCard === undefined) return { ok: false, error: "not_found" };
      const nowAppearance = currentAppearance(user, characterId, nowCard);
      const latest = nowAppearance?.stored ?? null;
      // Never commit a stale extraction when the card or cast sheet moved past this job's appearance.
      if (
        !nowAppearance?.complete ||
        nowAppearance.appearanceHash !== job.appearanceHash ||
        nowAppearance.sheet.fingerprint !== job.sheet.fingerprint
      ) {
        return { ok: true, profile: latest };
      }
      if (nowAppearance.ageConflict) return { ok: false, error: "figure_age_conflict" };
      if (answered.value === null) {
        if (nowAppearance.sheet.revision !== job.sheet.revision) {
          return { ok: true, profile: latest };
        }
        user.stores.figureProfiles.put(characterId, {
          appearanceHash: incompatibleFit(job.sheet),
          subjects: latest?.subjects ?? [],
        });
        return { ok: false, error: "figure_age_conflict" };
      }
      const entries = nowAppearance.sheet.entries;
      if (entries.length !== job.sheet.entries.length) {
        return { ok: true, profile: latest };
      }
      // Validate unique one-to-one coverage against the sheet sent to the model.
      if (duplicateExtractedNames(answered.value.subjects).length > 0) {
        return { ok: false, error: "figure_failed" };
      }
      const extractedForJob = matchExtractedSubjects(job.sheet.entries, answered.value.subjects);
      if (!extractedForJob.every((item): item is FigureExtractSubject => item !== undefined)) {
        return { ok: false, error: "figure_failed" };
      }
      // Remap validated extractions onto current entries by physical key + name so mid-flight
      // reorders of identical-anchor entries never swap subjects; fail cleanly if ambiguous.
      const extractedPerEntry = remapJobExtractions(job.sheet.entries, entries, extractedForJob);
      if (extractedPerEntry === null) {
        return { ok: false, error: "figure_failed" };
      }
      // Never let an older same-hash job overwrite a newer sheet job or forced local refresh that already committed.
      if (seq < seqState.committed) {
        return { ok: true, profile: latest };
      }
      const sameHash = nowAppearance.matches;
      const reconciledPrior = reconcilePriorSubjects(entries, latest?.subjects, sameHash);
      const subjects: FigureSubjectProfile[] = [];
      for (const [idx, entry] of entries.entries()) {
        const fresh = extractedPerEntry[idx];
        if (!fresh || (fresh.age === undefined && needsAgeReading(entry, nowAppearance.pending))) {
          return { ok: false, error: "figure_failed" };
        }
        // One-time readings fill gaps without changing a fitted body.
        // An explicit refresh still replaces the entire reading.
        const saved = sameHash && !job.force ? reconciledPrior[idx]?.extracted : undefined;
        const extracted = { ...(saved ?? fresh) };
        if (saved?.facePending) {
          delete extracted.facePending;
          delete extracted.face;
          if (fresh.face) extracted.face = fresh.face;
          if (fresh.beard !== undefined) extracted.beard = fresh.beard;
        }
        if (saved?.nipplesPending) {
          delete extracted.nipplesPending;
          if (fresh.intimate?.nipples) {
            const freshNip = fresh.intimate.nipples;
            const mergedNipples = { ...saved.intimate?.nipples, ...freshNip };
            if (freshNip.shape !== undefined) {
              if (freshNip.shape !== "inverted" && freshNip.inversion === undefined) {
                delete mergedNipples.inversion;
              }
            } else if (
              freshNip.inversion !== undefined &&
              freshNip.inversion <= 0.05 === (mergedNipples.shape === "inverted")
            ) {
              delete mergedNipples.shape;
            }
            extracted.intimate = { ...extracted.intimate, nipples: mergedNipples };
          }
        }
        if (fresh.age !== undefined && (!saved || nowAppearance.pending.has(entry.id))) {
          extracted.name = fresh.name;
          extracted.age = fresh.age;
          extracted.ageSource = nowAppearance.sheet.fingerprint;
        }
        subjects.push(
          resolveFigureSubject({
            entry,
            extracted,
            appearance: nowAppearance.appearance,
            legacyExtraction: saved !== undefined && nowAppearance.legacyExtraction,
            legacyPubicExtraction:
              saved !== undefined &&
              ((reconciledPrior[idx]?.version ?? 0) < 13 ||
                (latest != null && latest.appearanceHash !== nowAppearance.appearanceHash) ||
                nowAppearance.legacyExtraction),
            prior: reconciledPrior[idx],
            newSeed: () => figureSubjectSeed(characterId, entry.anchor.name),
          }),
        );
      }
      const profile = user.stores.figureProfiles.put(characterId, {
        appearanceHash: nowAppearance.appearanceHash,
        subjects,
      });
      seqState.committed = Math.max(seqState.committed, seq);
      evictSupersededJobs(user, hashKey, seqState.committed);
      return { ok: true, profile };
    };
    const settle = async (): Promise<AnalyzeOutcome> => {
      try {
        const settled = await recorder.settle(work, failed(call.model));
        if (jobs.get(jobKey)?.outcome === outcome) jobs.delete(jobKey);
        await user.flushIfDirty().catch(logFlushError(log));
        return settled;
      } finally {
        releaseSeq(user, hashKey, seqState);
        user.leave();
      }
    };
    const outcome = settle();
    jobs.set(jobKey, { seq, outcome });
    return outcome;
  }

  async function extractJob(
    user: UserInstance,
    characterId: string,
    card: CharacterCard,
    { sheet, appearanceHash, pending }: ExtractionSource,
    request: FigureAnalyzeRequest & { model: string },
    signal: AbortSignal,
  ): Promise<{ ok: true; outcome: Promise<AnalyzeOutcome> } | Refused> {
    const hashKey = `${characterId}:${appearanceHash}`;
    const namesKey = sheet.entries.map((e) => castKey(e.anchor.name)).join("\0");
    const jobKey = `${hashKey}:${sheet.fingerprint}:${sheet.revision}:${namesKey}`;
    const running = activeJob(user, hashKey, jobKey);
    if (running !== undefined) return { ok: true, outcome: running };
    // Reserve sequence synchronously with the captured sheet snapshot BEFORE awaiting async model lookup.
    const { seq, state: seqState } = reserveSeq(user, hashKey);
    let transferred = false;
    try {
      const target = await objectCallTarget(
        catalog,
        user,
        request,
        `figure-extract:${characterId}`,
        signal,
      );
      if (seq < seqState.committed) {
        return {
          ok: true,
          outcome: Promise.resolve({
            ok: true,
            profile: user.stores.figureProfiles.get(characterId),
            accounting: emptyAccounting(),
          }),
        };
      }
      const started = activeJob(user, hashKey, jobKey);
      if (started !== undefined) return { ok: true, outcome: started };
      if (!target.ok) return target;
      const { call } = target;
      const instructions = figureExtractInstructions();
      const message = withinMacros(() => figureExtractMessage(card, sheet.entries));
      const room = message && roomFor(call, [instructions, message], "figure.extract");
      if (!message || !room) return { ok: false, error: "prompt_too_long" };
      transferred = true;
      return {
        ok: true,
        outcome: startExtractJob(user, characterId, {
          jobKey,
          hashKey,
          seq,
          seqState,
          call,
          instructions,
          message,
          room,
          appearanceHash,
          sheet,
          pending,
          force: request.force === true,
        }),
      };
    } finally {
      if (!transferred) releaseSeq(user, hashKey, seqState);
    }
  }

  return new Hono<UserEnv>()
    .get("/:characterId", characterParam, (c) => {
      const { characterId } = c.req.valid("param");
      const { user } = c.var;
      const card = user.stores.characters.get(characterId)?.card;
      if (card === undefined) return notFound(c);
      const appearance = currentAppearance(user, characterId, card);
      return c.json(profileView(appearance?.stored ?? null, appearance), 200);
    })
    .post(
      "/:characterId/analyze",
      lifetime,
      characterParam,
      boundedBody(MAX_JSON_BYTES),
      zValidator("json", figureAnalyzeRequestSchema, invalid),
      async (c) => {
        const { characterId } = c.req.valid("param");
        const request = c.req.valid("json");
        const { user } = c.var;
        const card = user.stores.characters.get(characterId)?.card;
        if (card === undefined) return notFound(c);
        const appearance = currentAppearance(user, characterId, card);
        if (!appearance?.complete) {
          return c.json({ error: "cast_missing" as const }, 409);
        }
        if (appearance.ageConflict) return c.json({ error: "figure_age_conflict" as const }, 409);
        if (
          (request.model === undefined || !card.description.trim()) &&
          (appearance.pending.size ||
            (request.force && appearance.sheet.entries.some((entry) => !canShowCastFigure(entry))))
        ) {
          return c.json({ error: "cast_missing" as const }, 409);
        }
        const { sheet, appearanceHash, stored, matches: storedMatches } = appearance;
        if (
          stored !== null &&
          storedMatches &&
          !appearance.pending.size &&
          stored.subjects.length === sheet.entries.length &&
          !request.force &&
          (request.model === undefined || stored.subjects.every(hasFigureExtraction))
        ) {
          const rebound = rebindProfileToSheet(stored, sheet.entries, appearanceHash, appearance);
          const profile =
            rebound.changed || stored.appearanceHash !== appearanceHash
              ? user.stores.figureProfiles.put(characterId, {
                  appearanceHash,
                  subjects: rebound.profile.subjects,
                })
              : stored;
          return c.json(
            {
              profile,
              current: true,
              appearanceHash,
              ...appearance.memoryView(),
              accounting: emptyAccounting(),
            },
            200,
          );
        }
        // Local 0-token path, including cards with a blank description.
        if (request.model === undefined || card.description.trim() === "") {
          const sameHash = storedMatches;
          const reconciled = reconcilePriorSubjects(sheet.entries, stored?.subjects, sameHash);
          const subjects = sheet.entries.map((entry, idx) =>
            resolveFigureSubject({
              entry,
              extracted: sameHash && !request.force ? reconciled[idx]?.extracted : undefined,
              appearance: appearance.appearance,
              legacyExtraction: sameHash && !request.force && appearance.legacyExtraction,
              legacyPubicExtraction:
                sameHash &&
                !request.force &&
                ((reconciled[idx]?.version ?? 0) < 13 ||
                  (stored != null && stored.appearanceHash !== appearanceHash) ||
                  appearance.legacyExtraction),
              prior: reconciled[idx],
              newSeed: () => figureSubjectSeed(characterId, entry.anchor.name),
            }),
          );
          const profile = user.stores.figureProfiles.put(characterId, {
            appearanceHash,
            subjects,
          });
          // Forced local refresh supersedes any earlier detached model extraction still running for this hash.
          if (request.force) supersedeInFlight(user, `${characterId}:${appearanceHash}`);
          return c.json(
            {
              profile,
              current: true,
              appearanceHash,
              ...appearance.memoryView(),
              accounting: emptyAccounting(),
            },
            200,
          );
        }
        const { cancelled, signal } = streamSignal(c);
        const job = await extractJob(
          user,
          characterId,
          card,
          appearance,
          { ...request, model: request.model },
          signal,
        );
        if (!job.ok) {
          return refusedBeforeCall(
            c,
            log,
            "figure.refused",
            request.model,
            job.error,
            REFUSAL_STATUSES,
            "figure.extract",
          );
        }
        return streamedJson(
          c,
          { cancelled, failure: { log, event: "figure.extract.error", code: "figure_failed" } },
          async () => {
            const outcome = (await untilAborted(job.outcome, signal)) ?? ABORTED;
            const accounting = "accounting" in outcome ? { accounting: outcome.accounting } : {};
            if (!outcome.ok) return { ...refusalBody(outcome), ...accounting };
            const nowCard = user.stores.characters.get(characterId)?.card;
            const nowApp =
              nowCard === undefined ? null : currentAppearance(user, characterId, nowCard);
            return {
              ...profileView(outcome.profile, nowApp),
              ...accounting,
            };
          },
        );
      },
    )
    .patch(
      "/:characterId/subjects/:subjectId",
      lifetime,
      subjectParams,
      boundedBody(MAX_JSON_BYTES),
      zValidator("json", figureSubjectPatchRequestSchema, invalid),
      (c) => {
        const { characterId, subjectId } = c.req.valid("param");
        const request = c.req.valid("json");
        const { user } = c.var;
        const card = user.stores.characters.get(characterId)?.card;
        if (card === undefined) return notFound(c);
        const appearance = currentAppearance(user, characterId, card);
        if (appearance === null) return c.json({ error: "cast_missing" as const }, 409);
        // A refresh in another tab can invalidate the fit. Use the same
        // reload path as any other superseded edit, including portrait writes.
        if (appearance.ageConflict) return conflict(c, appearance.stored?.revision ?? 0);
        const { sheet, appearanceHash } = appearance;
        const targetIndex = sheet.entries.findIndex((e) => e.id === subjectId);
        if (targetIndex < 0) return notFound(c);
        if (!appearance.visible.has(subjectId))
          return c.json({ error: "cast_missing" as const }, 409);

        const updated = user.stores.figureProfiles.patch(
          characterId,
          request.revision,
          (existing) => {
            const sameHash = appearance.matches;
            const isLegacyHash =
              existing !== null && sameHash && existing.appearanceHash !== appearanceHash;
            const reconciled = reconcilePriorSubjects(sheet.entries, existing?.subjects, sameHash);
            let nextHash = appearanceHash;
            const subjects = sheet.entries.flatMap<FigureSubjectProfile>((entry, idx) => {
              const prior = reconciled[idx];
              // Keep a hidden person's fit and its prompt version together.
              // A neighbour's edit must not certify stale or clipped readings.
              if (!appearance.visible.has(entry.id)) {
                if (prior && existing) {
                  nextHash = sameHash
                    ? existing.appearanceHash
                    : sha256(JSON.stringify(["figure.partial", appearanceHash]));
                }
                return prior ?? [];
              }
              if (entry.id === subjectId) {
                const nextOverrides = request.reset
                  ? null
                  : Object.keys(request.patch).length > 0
                    ? mergeUserOverrides(prior?.overrides, request.patch)
                    : prior?.overrides;
                return resolveFigureSubject({
                  entry,
                  extracted: sameHash ? prior?.extracted : undefined,
                  appearance: appearance.appearance,
                  legacyExtraction: sameHash && appearance.legacyExtraction,
                  legacyPubicExtraction:
                    sameHash &&
                    prior !== undefined &&
                    (prior.version < 13 || isLegacyHash || appearance.legacyExtraction),
                  prior,
                  overrides: nextOverrides,
                  ...(request.portraitFace === undefined
                    ? {}
                    : { portraitFace: request.portraitFace }),
                  newSeed: () => figureSubjectSeed(characterId, entry.anchor.name),
                });
              }
              if (sameHash && prior !== undefined) {
                if (isLegacyHash || prior.version < FIGURE_PROFILE_VERSION) {
                  return resolveFigureSubject({
                    entry,
                    extracted: prior.extracted,
                    appearance: appearance.appearance,
                    legacyExtraction: appearance.legacyExtraction,
                    legacyPubicExtraction:
                      prior.version < 13 || isLegacyHash || appearance.legacyExtraction,
                    prior,
                    overrides: prior.overrides,
                    newSeed: () => prior.seed,
                  });
                }
                return {
                  ...prior,
                  id: entry.id,
                  name: entry.anchor.name,
                  appearanceKey: subjectAppearanceKey(entry),
                };
              }
              return resolveFigureSubject({
                entry,
                appearance: appearance.appearance,
                prior,
                overrides: prior?.overrides,
                newSeed: () => figureSubjectSeed(characterId, entry.anchor.name),
              });
            });
            return { appearanceHash: nextHash, subjects };
          },
        );
        if (updated.status === "missing") return notFound(c);
        if (updated.status === "conflict") return conflict(c, updated.revision);
        return c.json(profileView(updated.value, appearance), 200);
      },
    );
}
