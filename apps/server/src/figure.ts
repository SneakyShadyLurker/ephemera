import { createHash } from "node:crypto";
import {
  type CallAccounting,
  type CastSheet,
  type CharacterCard,
  cardHasFigures,
  castFingerprintInput,
  castKey,
  clampFigureExtractAnswer,
  duplicateExtractedNames,
  FIGURE_PROFILE_VERSION,
  type FigureAnalyzeRequest,
  type FigureExtractSubject,
  type FigureProfile,
  type FigureRefusal,
  figureAnalyzeRequestSchema,
  figureAppearanceHash,
  figureExtractAnswerSchema,
  figureExtractInstructions,
  figureExtractMessage,
  figureSeed,
  figureSubjectPatchRequestSchema,
  matchExtractedSubjects,
  matchesFigureAppearanceHash,
  mergeUserOverrides,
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

/** Coalesced per-user in-flight extraction jobs keyed by `${characterId}:${appearanceHash}:${namesKey}`. */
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

  /** Current appearance hash for a card with a current cast sheet; null otherwise. */
  const currentAppearance = (
    user: UserInstance,
    characterId: string,
    card: CharacterCard,
  ): { sheet: CastSheet; appearanceHash: string; tags: readonly string[] } | null => {
    if (!cardHasFigures(card.tags)) return null;
    const sheet = user.stores.castSheets.get(characterId);
    if (sheet === null || !isCurrentSheet(sheet, card)) return null;
    return {
      sheet,
      appearanceHash: figureAppearanceHash(sheet.entries, card.tags),
      tags: card.tags,
    };
  };

  /**
   * Builds the public profile view; when `profile` matches the current sheet's
   * appearance hash (including unchanged legacy v1 rows), rebinds subject UUIDs/names
   * one-to-one so cast rereads keep saved seeds, extractions, and user locks intact without another LLM call.
   */
  const profileView = (
    profile: FigureProfile | null,
    appearance: { sheet: CastSheet; appearanceHash: string; tags: readonly string[] } | null,
  ) => {
    const current =
      profile !== null &&
      appearance !== null &&
      matchesFigureAppearanceHash(
        profile.appearanceHash,
        appearance.sheet.entries,
        appearance.tags,
      );
    const bound =
      current && profile !== null && appearance !== null
        ? rebindProfileToSheet(profile, appearance.sheet.entries, appearance.appearanceHash).profile
        : profile;
    return {
      profile: bound,
      current,
      appearanceHash: appearance?.appearanceHash ?? null,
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
    job: {
      jobKey: string;
      hashKey: string;
      seq: number;
      seqState: ExtractSeqState;
      call: ObjectCallTarget;
      instructions: string;
      message: string;
      room: number;
      appearanceHash: string;
      sheet: CastSheet;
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
        schema: figureExtractAnswerSchema,
        clamp: clampFigureExtractAnswer,
        correct: (value) => {
          const dups = duplicateExtractedNames(value.subjects);
          const matched = matchExtractedSubjects(job.sheet.entries, value.subjects);
          const missing = job.sheet.entries
            .filter((_, i) => matched[i] === undefined)
            .map((e) => e.anchor.name);
          if (dups.length === 0 && missing.length === 0) return null;
          const issues: string[] = [];
          if (dups.length > 0) {
            issues.push(`duplicate subject(s): ${dups.join(", ")}`);
          }
          if (missing.length > 0) {
            issues.push(`omitted or unmatched subject(s): ${missing.join(", ")}`);
          }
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
      const latest = user.stores.figureProfiles.get(characterId);
      // Never commit a stale extraction when the card or cast sheet moved past this job's appearance.
      if (nowAppearance === null || nowAppearance.appearanceHash !== job.appearanceHash) {
        return { ok: true, profile: latest };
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
      const sameHash =
        latest !== null &&
        matchesFigureAppearanceHash(latest.appearanceHash, entries, nowAppearance.tags);
      const reconciledPrior = reconcilePriorSubjects(entries, latest?.subjects, sameHash);
      const subjects = entries.map((entry, idx) =>
        resolveFigureSubject({
          entry,
          extracted: extractedPerEntry[idx],
          prior: reconciledPrior[idx],
          newSeed: () => figureSeed(entry.anchor.name),
        }),
      );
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
    sheet: CastSheet,
    appearanceHash: string,
    request: FigureAnalyzeRequest & { model: string },
    signal: AbortSignal,
  ): Promise<{ ok: true; outcome: Promise<AnalyzeOutcome> } | Refused> {
    const hashKey = `${characterId}:${appearanceHash}`;
    const namesKey = sheet.entries.map((e) => castKey(e.anchor.name)).join("\0");
    const jobKey = `${hashKey}:${namesKey}`;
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
      const profile = user.stores.figureProfiles.get(characterId);
      return c.json(profileView(profile, appearance), 200);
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
        if (appearance === null) {
          return c.json({ error: "cast_missing" as const }, 409);
        }
        const { sheet, appearanceHash, tags } = appearance;
        const stored = user.stores.figureProfiles.get(characterId);
        const storedMatches =
          stored !== null &&
          matchesFigureAppearanceHash(stored.appearanceHash, sheet.entries, tags);
        const hasExtracted =
          stored !== null &&
          stored.subjects.length === sheet.entries.length &&
          stored.subjects.every((s) => s.extracted !== undefined);
        if (
          stored !== null &&
          storedMatches &&
          !request.force &&
          (request.model === undefined || hasExtracted || sheet.entries.length === 0)
        ) {
          const rebound = rebindProfileToSheet(stored, sheet.entries, appearanceHash);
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
              accounting: emptyAccounting(),
            },
            200,
          );
        }
        // Local 0-token path (or card with zero subjects / blank description): resolve deterministically & persist.
        if (
          request.model === undefined ||
          sheet.entries.length === 0 ||
          card.description.trim() === ""
        ) {
          const sameHash = storedMatches;
          const reconciled = reconcilePriorSubjects(sheet.entries, stored?.subjects, sameHash);
          const subjects = sheet.entries.map((entry, idx) =>
            resolveFigureSubject({
              entry,
              extracted: sameHash && !request.force ? reconciled[idx]?.extracted : undefined,
              prior: reconciled[idx],
              newSeed: () => figureSeed(entry.anchor.name),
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
          sheet,
          appearanceHash,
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
        const { sheet, appearanceHash, tags } = appearance;
        const targetIndex = sheet.entries.findIndex((e) => e.id === subjectId);
        if (targetIndex < 0) return notFound(c);

        const updated = user.stores.figureProfiles.patch(
          characterId,
          request.revision,
          (existing) => {
            const sameHash =
              existing !== null &&
              matchesFigureAppearanceHash(existing.appearanceHash, sheet.entries, tags);
            const isLegacyHash =
              existing !== null && sameHash && existing.appearanceHash !== appearanceHash;
            const reconciled = reconcilePriorSubjects(sheet.entries, existing?.subjects, sameHash);
            const subjects = sheet.entries.map((entry, idx) => {
              const prior = reconciled[idx];
              if (entry.id === subjectId) {
                const nextOverrides = request.reset
                  ? null
                  : Object.keys(request.patch).length > 0
                    ? mergeUserOverrides(prior?.overrides, request.patch)
                    : prior?.overrides;
                return resolveFigureSubject({
                  entry,
                  extracted: sameHash ? prior?.extracted : undefined,
                  prior,
                  overrides: nextOverrides,
                  ...(request.portraitFace === undefined
                    ? {}
                    : { portraitFace: request.portraitFace }),
                  newSeed: () => figureSeed(entry.anchor.name),
                });
              }
              if (sameHash && prior !== undefined) {
                if (isLegacyHash || prior.version < FIGURE_PROFILE_VERSION) {
                  return resolveFigureSubject({
                    entry,
                    extracted: prior.extracted,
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
                prior,
                overrides: prior?.overrides,
                newSeed: () => figureSeed(entry.anchor.name),
              });
            });
            return { appearanceHash, subjects };
          },
        );
        if (updated.status === "missing") return notFound(c);
        if (updated.status === "conflict") return conflict(c, updated.revision);
        return c.json(profileView(updated.value, appearance), 200);
      },
    );
}
