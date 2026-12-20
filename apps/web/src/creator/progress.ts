import { COMFYUI_BUSY, UPSTREAM_NOTE } from "@/lib/text";
import type { ArtRun } from "./art-slice.ts";

type ArtFailureCode = Extract<ArtRun, { status: "failed" }>["code"];
type ArtSkipReason = Extract<ArtRun, { status: "skipped" }>["reason"];

/*
 * What the screen says while portraits are made, for the first batch and
 * for New art alike, or while a scene's one picture is: the stage, a count
 * where the stage has one, the frame's line, and after a silence who the run
 * waits for. A silence is measured from the last word the run sent, so a
 * live run never shows one. A one-picture workflow paints the portraits one
 * run at a time: its stages then name the portrait they work on, as
 * "Developing portrait 2 of 4", or say it as their detail while ComfyUI
 * prepares the run.
 */

/** What a run makes: the creator's four portraits, or a scene's one picture. */
type ArtNoun = "portraits" | "picture";

/** The run's noun in each phrase that names it; only the portraits are counted as they arrive. */
const NOUNS = {
  portraits: {
    the: "the portraits",
    onTheirWay: "The portraits are still on their way.",
    timeout: "The art ran past its deadline.",
    comfyui: "ComfyUI failed or returned an unusable batch.",
    stream: "The connection broke off before all four images arrived.",
    empty: "Add a description or opening before creating art.",
    skipSubject: "ComfyUI",
    skipFallback: "The portrait status could not be checked.",
  },
  picture: {
    the: "the picture",
    onTheirWay: "The picture is still on its way.",
    timeout: "The picture ran past its deadline.",
    comfyui: "ComfyUI failed or returned an unusable picture.",
    stream: "The connection broke off before the picture arrived.",
    empty: "The chat has nothing to picture yet.",
    skipSubject: "It",
    skipFallback: "Its status could not be checked.",
  },
} as const;

/** Why an art or scene run failed, in a sentence. */
export function artFailureReason(code: ArtFailureCode, noun: ArtNoun = "portraits"): string {
  const words = NOUNS[noun];
  switch (code) {
    case "upstream":
      return "The model could not write the image prompt.";
    case "upstream_busy":
    case "upstream_signed_out":
    case "upstream_quota":
    case "upstream_refused":
      return UPSTREAM_NOTE[code];
    case "too_large":
      return "The image prompt source is too long for this model. Choose a model with a larger context window.";
    case "timeout":
      return words.timeout;
    case "not_configured":
      return "No ComfyUI address is saved.";
    case "not_allowed":
      return "This server does not allow the saved ComfyUI address.";
    case "comfyui":
      return words.comfyui;
    case "comfyui_busy":
      return COMFYUI_BUSY;
    case "stream":
      return words.stream;
    case "not_found":
      return "This character was deleted.";
    case "reference":
      return "The stored portrait could not be prepared for the model.";
    case "empty":
      return words.empty;
    case "no_model":
      return "Choose a model to write the image prompt.";
  }
}

/** Why ComfyUI was not asked, in a sentence. */
export function artSkippedReason(reason: ArtSkipReason, noun: ArtNoun = "portraits"): string {
  const words = NOUNS[noun];
  switch (reason) {
    case "missing":
      return `${words.skipSubject} is missing nodes or models the chosen workflow needs; Settings lists them.`;
    case "unavailable":
      return `${words.skipSubject} could not be reached or is not ready.`;
    case "off":
      return "No ComfyUI address is saved.";
    default:
      return words.skipFallback;
  }
}

interface ArtProgress {
  /** What is happening now. */
  label: string;
  /** Sampling steps, portraits received, or the run's place in a busy worker's waiting list. */
  detail?: string;
  /** The frame's line: a measured fraction, or `pending` while the stage has no measure. */
  line?: number | "pending";
  /** Said once `after` ms pass without word from the run. */
  quiet?: { text: string; after: number };
}

/** The progress of a run in flight; null when nothing is on its way. */
export function artProgress(art: ArtRun | null, noun: ArtNoun = "portraits"): ArtProgress | null {
  const words = NOUNS[noun];
  if (art?.status === "waiting") return { label: "Waiting for you to sign in" };
  if (art?.status !== "running") return null;
  const { value, max } = art;
  const picture =
    art.picture === undefined || noun !== "portraits"
      ? undefined
      : `${art.picture.number} of ${art.picture.of}`;
  /** What the painting stages name: the portrait of the batch a run paints, or the whole run. */
  const the = picture === undefined ? words.the : `portrait ${picture}`;
  /** A preparing stage's detail: which portrait the run is for. */
  const which = picture === undefined ? {} : { detail: `Portrait ${picture}` };
  switch (art.phase) {
    case "status":
      return {
        label: "Checking ComfyUI",
        line: "pending",
        quiet: { text: "ComfyUI is slow to answer.", after: 10_000 },
      };
    case "preparing":
      return {
        label: "Preparing the art request",
        line: "pending",
        quiet: { text: "The request is taking a while to start.", after: 15_000 },
      };
    case "prompt":
      // Written: the server hands it to ComfyUI.
      return value < max
        ? {
            label: "Writing the image prompt",
            line: "pending",
            quiet: { text: "Still waiting for the model.", after: 30_000 },
          }
        : {
            label: "Sending it to ComfyUI",
            line: "pending",
            quiet: { text: "ComfyUI is slow to answer.", after: 15_000 },
          };
    case "starting":
      return {
        label: "ComfyUI is starting up",
        ...which,
        line: "pending",
        quiet: { text: "ComfyUI is taking a while to start.", after: 30_000 },
      };
    case "busy":
      // Atelier's waiting list says the run's place when it knows it; a new place counts as word from the run.
      return {
        label: "ComfyUI is busy with another job",
        ...(art.position === undefined
          ? {}
          : { detail: art.position === 1 ? "Next in line" : `Number ${art.position} in line` }),
        line: "pending",
        quiet: { text: "Still waiting for ComfyUI to free up.", after: 60_000 },
      };
    case "queued":
      return {
        label: "Waiting in ComfyUI's queue",
        ...which,
        line: "pending",
        quiet: { text: "ComfyUI has not started it yet.", after: 30_000 },
      };
    case "loading":
      return {
        label: "ComfyUI is getting ready",
        ...which,
        line: "pending",
        quiet: { text: "ComfyUI is taking a while to start.", after: 45_000 },
      };
    case "running":
      // After the last step ComfyUI decodes and sends the images; nothing measures that.
      return value < max
        ? {
            label: `Developing ${the}`,
            detail: `Step ${value} of ${max}`,
            line: max > 0 ? value / max : 0,
            quiet: { text: "No new step from ComfyUI for a while.", after: 20_000 },
          }
        : {
            label: `Finishing ${the}`,
            line: "pending",
            quiet: { text: words.onTheirWay, after: 30_000 },
          };
    case "decoding":
      return {
        label: `Decoding ${the}`,
        line: "pending",
        quiet: { text: words.onTheirWay, after: 30_000 },
      };
    case "sending":
      return {
        label: `Sending ${the}`,
        line: "pending",
        quiet: { text: words.onTheirWay, after: 30_000 },
      };
    case "receiving":
      // The four arrive moments apart; the line holds full rather than start over.
      return {
        label: `Receiving ${words.the}`,
        detail: `${value} of ${max}`,
        line: 1,
        quiet: { text: words.onTheirWay, after: 20_000 },
      };
  }
}
