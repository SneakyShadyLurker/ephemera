import type { SpecName } from "./areas.ts";

export const SERVER_HOPS = ["S-data", "S-tmp", "S-log", "S-home", "S-repo"] as const;
export type ServerHop = (typeof SERVER_HOPS)[number];

/**
 * The retention matrix: every class of content that must not persist and
 * every way it can end, by the label its canaries carry
 * (`<marker>-<label>-<id>`) and the spec that produces it. A producer proves
 * that the canary reached its surface; the spec then scans the browser's hops
 * for it and e2e/server-writes.check.ts the servers'.
 */
const ROWS = {
  "retention.spec.ts": {
    in: "input",
    out: "output",
    think: "reasoning",
    cnote: "chat sent beside a Character's Note",
    lore: "lorebook activation",
    prompt: "inspector prompt",
    swipe: "swipes",
    cont: "continuations",
    imp: "impersonated drafts",
    draft: "draft",
    edit: "edits",
    bf: "back/forward",
    timed: "lorebook timed effects",
    event: "event state",
    macro: "local and global macro variables",
    reload: "reload",
    big: "oversized chat",
    err: "upstream error",
    stop: "cancellation",
    clear: "Clear during streaming",
    drop: "connection lost mid-reply",
    expiry: "session expiry mid-send",
    bad: "malformed requests",
  },
  "memory-retention.spec.ts": {
    memerr: "memory: upstream error",
    memclear: "memory: Clear mid-call",
    mem: "memory: the remembered span",
    memfold: "memory: a span folded in a request",
  },
  "cast-retention.spec.ts": {
    castsheet: "cast sheet: character data",
    cast: "cast register: the keeper's answer",
    castclear: "cast register: Clear mid-call",
    castedit: "cast register: an owner correction",
    memcast: "memory cast: source and scene state",
    casterr: "cast register: keeper upstream error",
  },
  "creator-retention.spec.ts": {
    crok: "creation drafts: success before Keep",
    crreload: "creation drafts: reload",
    crdiscard: "creation drafts: Rewrite, then Discard",
    crcomfy: "creation drafts: ComfyUI error",
    crnav: "creation drafts: navigation away",
    crretry: "creation drafts: automatic retry",
    crstop: "creation drafts: Stop mid-stream",
    crerr: "creation drafts: upstream error",
    crbrain: "creation drafts: brainstorm",
    saok: "sheet art: candidates before Use",
    sause: "sheet art: Use as portrait",
    icok: "image card: kept",
    icerr: "image card: upstream error",
    icinvalid: "image card: unusable answer",
    icstop: "image card: caller disconnect",
  },
  "rework-retention.spec.ts": {
    rwok: "rework drafts: review before Apply",
    rwreload: "rework drafts: reload",
    rwnav: "rework drafts: navigation away",
    rwdiscard: "rework drafts: Discard",
    rwstop: "rework drafts: Stop mid-stream",
    rwerr: "rework drafts: upstream error",
    rwapply: "rework drafts: Apply with a rejected change",
    rcok: "collection rework drafts: review before Apply",
    rcreload: "collection rework drafts: reload",
    rcnav: "collection rework drafts: navigation away",
    rcdiscard: "collection rework drafts: Discard",
    rcapply: "collection rework drafts: Apply with a rejected change",
  },
  "pictures-retention.spec.ts": {
    scene: "scene picture: painted",
    scenepassage: "scene picture: a selected passage",
    sceneerr: "scene picture: ComfyUI error",
    scenestop: "scene picture: Stop mid-paint",
    sceneclear: "scene picture: Clear mid-paint",
    wf: "imported workflow: the prompt place's text",
  },
  "restart.spec.ts": {
    rst: "server restart mid-stream",
    crrst: "creation drafts: server restart mid-generation",
  },
} as const satisfies Partial<Record<SpecName, Record<string, string>>>;

type Rows = typeof ROWS;
export type RowLabel = { [Spec in keyof Rows]: keyof Rows[Spec] & string }[keyof Rows];

export const MATRIX_ROWS = Object.fromEntries(
  Object.entries(ROWS).flatMap(([owner, rows]) =>
    Object.entries(rows).map(([label, row]) => [label, { row, owner }]),
  ),
) as Record<RowLabel, { row: string; owner: SpecName }>;

/** A missing marker fails unless its producer was excluded from a focused run. */
export function retentionRowPolicy(
  label: RowLabel,
  markers: readonly string[],
  focusedSpecs: readonly string[] | undefined,
): "scan" | "skip" {
  if (markers.includes(label)) return "scan";
  const { row, owner } = MATRIX_ROWS[label];
  if (focusedSpecs !== undefined && !focusedSpecs.includes(owner)) return "skip";
  throw new Error(`row did not run: ${row} (${label})`);
}
