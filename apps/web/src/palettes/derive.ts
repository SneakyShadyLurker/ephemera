import {
  contrastRatio,
  PALETTE_ROLES,
  type Palette,
  type PaletteRole,
  type PaletteScheme,
  paletteProperty,
  paletteSchemeSchema,
} from "@ephemera/core";
import type { Scheme } from "@/app/theme.tsx";
import {
  type FollowingRole,
  isFollowing,
  type KeyRole,
  PALETTE_RULES,
  type PaletteRule,
} from "./roles.ts";

/*
 * The palette editor's colour work, done in pure CSS Color 4 OKLCH math so
 * dragging a colour picker never touches the DOM or triggers synchronous style
 * recalculation. Every value is `#rrggbb`.
 *
 * A role the player has not set by hand follows its key colour relative to
 * the palette it started from: surfaces, borders and secondary text keep
 * their OKLCH distance from their key, and inks keep their contrast on their
 * ground. The result depends only on the base, the current key colours and
 * the hand-set roles, never on the order of edits, and a role whose key and
 * ground are unchanged keeps the base's exact value.
 */

type Oklch = [l: number, c: number, h: number];

/** Below this chroma a colour is grey and its hue means nothing. */
const GREY = 0.02;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

const clampChannel = (c: number) =>
  Math.round(Math.min(1, Math.max(0, c)) * 255)
    .toString(16)
    .padStart(2, "0");

const toHex = (channels: number[]) =>
  `#${clampChannel(channels[0] ?? 0)}${clampChannel(channels[1] ?? 0)}${clampChannel(channels[2] ?? 0)}`;

const numbers = (value: string) => (value.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);

const oklchCache = new Map<string, Oklch>();

/** `#rrggbb` to CSS Color 4 OKLCH (Björn Ottosson's exact sRGB -> OKLab matrices). */
function oklchOf(hex: string): Oklch {
  const cached = oklchCache.get(hex);
  if (cached !== undefined) return cached;
  const r = srgbToLinear(Number.parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(Number.parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(Number.parseInt(hex.slice(5, 7), 16) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bLab = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const c = Math.hypot(a, bLab);
  const h = c < 1e-6 ? 0 : (Math.atan2(bLab, a) * RAD_TO_DEG + 360) % 360;
  const value: Oklch = [L, c, h];
  oklchCache.set(hex, value);
  return value;
}

/** OKLCH to `#rrggbb`, clipped to sRGB (matches `color(from oklch(...) srgb r g b)`). */
function fromOklch([lIn, cIn, h]: Oklch): string {
  const L = Math.min(1, Math.max(0, lIn));
  const C = Math.max(0, cIn);
  const rad = h * DEG_TO_RAD;
  const a = C * Math.cos(rad);
  const b = C * Math.sin(rad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return `#${clampChannel(linearToSrgb(Math.max(0, rLin)))}${clampChannel(
    linearToSrgb(Math.max(0, gLin)),
  )}${clampChannel(linearToSrgb(Math.max(0, bLin)))}`;
}

/** The role's chroma and hue moved with its key's change since the base. */
function tinted(role: Oklch, keyBefore: Oklch, keyNow: Oklch): [c: number, h: number] {
  const c = Math.max(0, role[1] + keyNow[1] - keyBefore[1]);
  if (keyBefore[1] < GREY) return [c, keyNow[1] < GREY ? role[2] : keyNow[2]];
  return [c, role[2] + keyNow[2] - keyBefore[2]];
}

/** The lightness at which `[c, h]` meets `target` contrast on `ground`, on the given side of it. */
function atContrast(c: number, h: number, ground: string, target: number, lighter: boolean) {
  const groundL = oklchOf(ground)[0];
  let [lo, hi] = lighter ? [groundL, 1] : [0, groundL];
  for (let step = 0; step < 18; step++) {
    const mid = (lo + hi) / 2;
    const short = contrastRatio(fromOklch([mid, c, h]), ground) < target;
    if (short === lighter) lo = mid;
    else hi = mid;
  }
  return fromOklch([lighter ? hi : lo, c, h]);
}

function follow(role: FollowingRole, base: PaletteScheme, now: PaletteScheme): string {
  const rule: PaletteRule = PALETTE_RULES[role];
  const inputs: KeyRole[] =
    rule.by === "distance" ? [rule.key] : [rule.ground, ...(rule.hue === "own" ? [] : [rule.hue])];
  if (inputs.every((key) => base[key] === now[key])) return base[role];
  const own = oklchOf(base[role]);
  if (rule.by === "distance") {
    const before = oklchOf(base[rule.key]);
    const after = oklchOf(now[rule.key]);
    const [c, h] = rule.hue === "key" ? tinted(own, before, after) : [own[1], own[2]];
    return fromOklch([after[0] + own[0] - before[0], c, h]);
  }
  const [c, h] =
    rule.hue === "own"
      ? [own[1], own[2]]
      : tinted(own, oklchOf(base[rule.hue]), oklchOf(now[rule.hue]));
  const target = contrastRatio(base[role], base[rule.ground]);
  const lighter = own[0] > oklchOf(base[rule.ground])[0];
  return atContrast(c, h, now[rule.ground], target, lighter);
}

/**
 * The scheme with every role the player has not set by hand following the
 * current key colours, relative to `base` (the palette it started from).
 */
export function deriveScheme(
  base: PaletteScheme,
  now: PaletteScheme,
  handSet: readonly PaletteRole[],
): PaletteScheme {
  const derived = { ...now };
  for (const role of PALETTE_ROLES) {
    if (isFollowing(role) && !handSet.includes(role)) derived[role] = follow(role, base, now);
  }
  return derived;
}

/**
 * The classes that set a scheme. A stylesheet rule rather than an inline
 * style: the production build rewrites `light-dark()` into variables that
 * only a `color-scheme` rule in a stylesheet sets, and that resolve on the
 * element declaring a palette token, so a scheme reads a palette only on the
 * element carrying both; the dev server resolves it natively from the same
 * property. PalettePicker's swatches use them too.
 */
export const SCHEME_CLASS = { light: "[color-scheme:light]", dark: "[color-scheme:dark]" } as const;

const builtInCache = new Map<Palette, { light: PaletteScheme; dark: PaletteScheme }>();

/** A built-in palette's two schemes, from styles.css as the browser resolves them. */
export function readBuiltIn(palette: Palette): { light: PaletteScheme; dark: PaletteScheme } {
  const cached = builtInCache.get(palette);
  if (cached !== undefined) return cached;
  const host = document.createElement("div");
  host.hidden = true;
  host.setAttribute("aria-hidden", "true");
  host.dataset.palette = palette;
  const swatch = document.createElement("span");
  host.append(swatch);
  document.body.append(host);
  const read = (scheme: Scheme) => {
    host.className = SCHEME_CLASS[scheme];
    return paletteSchemeSchema.parse(
      Object.fromEntries(
        PALETTE_ROLES.map((role) => {
          swatch.style.color = `color(from var(${paletteProperty(role)}) srgb r g b)`;
          return [role, toHex(numbers(getComputedStyle(swatch).color))];
        }),
      ),
    );
  };
  const schemes = { light: read("light"), dark: read("dark") };
  host.remove();
  builtInCache.set(palette, schemes);
  return schemes;
}
