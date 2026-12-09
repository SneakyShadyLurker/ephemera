import type { KEY_ROLES, Palette, PaletteRole } from "@ephemera/core";

/*
 * How the palette editor names core's PALETTE_ROLES and groups them: the
 * key colours always shown, the rest under All colours, each with the key
 * colour it follows until the player sets it by hand (derive.ts).
 */

export type KeyRole = (typeof KEY_ROLES)[number];

/** The built-in palettes' names on screen. */
export const BUILT_IN_NAMES = {
  lamplight: "Lamplight",
  catppuccin: "Catppuccin",
  "rose-pine": "Rosé Pine",
  nord: "Nord",
  gruvbox: "Gruvbox",
  "tokyo-night": "Tokyo Night",
} as const satisfies Record<Palette, string>;

export const ROLE_LABELS = {
  canvas: "Background",
  surface: "Panels",
  "surface-hover": "Hover",
  "surface-pressed": "Pressed",
  "surface-selected": "Selected",
  rush: "Borders",
  ink: "Text",
  narration: "Secondary text",
  "ink-action": "Actions",
  "ink-thought": "Thoughts",
  "ink-narration": "Narration",
  reed: "Muted text",
  "control-edge": "Control outlines",
  "text-disabled": "Disabled text",
  dusk: "Accent",
  "dusk-hover": "Accent hover",
  "dusk-line": "Focus line",
  "on-dusk": "Text on accent",
  ember: "Error",
  "error-surface": "Error background",
  "tone-rose": "Highlight 1",
  "tone-sage": "Highlight 2",
  "tone-iris": "Highlight 3",
  "tone-mist": "Quiet passages",
} as const satisfies Record<PaletteRole, string>;

/** How each following role derives from the key colours (used by `derive.ts` and `FOLLOWS`). */
export type PaletteRule =
  | { by: "distance"; key: KeyRole; hue: "key" | "own" }
  | { by: "contrast"; ground: KeyRole; hue: KeyRole | "own" };

export const PALETTE_RULES = {
  "surface-hover": { by: "distance", key: "surface", hue: "key" },
  "surface-pressed": { by: "distance", key: "surface", hue: "key" },
  "surface-selected": { by: "distance", key: "surface", hue: "key" },
  rush: { by: "distance", key: "canvas", hue: "key" },
  "error-surface": { by: "distance", key: "canvas", hue: "own" },
  narration: { by: "distance", key: "ink", hue: "key" },
  "dusk-hover": { by: "distance", key: "dusk", hue: "key" },
  reed: { by: "contrast", ground: "canvas", hue: "ink" },
  "ink-action": { by: "contrast", ground: "canvas", hue: "ink" },
  "ink-thought": { by: "contrast", ground: "canvas", hue: "ink" },
  "ink-narration": { by: "contrast", ground: "canvas", hue: "ink" },
  "text-disabled": { by: "contrast", ground: "canvas", hue: "ink" },
  "control-edge": { by: "contrast", ground: "canvas", hue: "ink" },
  "dusk-line": { by: "contrast", ground: "canvas", hue: "dusk" },
  "on-dusk": { by: "contrast", ground: "dusk", hue: "own" },
  ember: { by: "contrast", ground: "canvas", hue: "own" },
  "tone-mist": { by: "contrast", ground: "canvas", hue: "own" },
} as const satisfies Record<Exclude<PaletteRole, KeyRole>, PaletteRule>;

export type FollowingRole = keyof typeof PALETTE_RULES;

/** The key colour each other role follows, derived from `PALETTE_RULES` for the "Follows …" note. */
export const FOLLOWS = Object.fromEntries(
  (Object.entries(PALETTE_RULES) as [FollowingRole, PaletteRule][]).map(([role, rule]) => [
    role,
    rule.by === "distance" ? rule.key : rule.hue === "own" ? rule.ground : rule.hue,
  ]),
) as Record<FollowingRole, KeyRole>;

export const isFollowing = (role: PaletteRole): role is FollowingRole => role in PALETTE_RULES;

/** The key colours, grouped as the editor shows them. */
export const KEY_GROUPS: readonly { title: string; roles: readonly KeyRole[]; note: string }[] = [
  {
    title: "Room",
    roles: ["canvas", "surface"],
    note: "The page and the panels on it; hover, borders and outlines follow.",
  },
  { title: "Text", roles: ["ink"], note: "Interface text and speech; the story's voices follow." },
  { title: "Accent", roles: ["dusk"], note: "Buttons, the lamp and focus." },
  {
    title: "Highlights",
    roles: ["tone-rose", "tone-sage", "tone-iris"],
    note: "Highlighted words, with a faint wash of the same colour behind them.",
  },
];

/** Every other role, grouped under All colours. */
export const MORE_GROUPS: readonly { title: string; roles: readonly FollowingRole[] }[] = [
  { title: "Room", roles: ["surface-hover", "surface-pressed", "surface-selected", "rush"] },
  { title: "Interface text", roles: ["reed", "narration", "text-disabled"] },
  { title: "Story voices", roles: ["ink-action", "ink-thought", "ink-narration"] },
  { title: "Accent and controls", roles: ["dusk-hover", "dusk-line", "on-dusk", "control-edge"] },
  { title: "Signals", roles: ["ember", "error-surface"] },
  { title: "Highlights", roles: ["tone-mist"] },
];
