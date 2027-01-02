import type { CastAnchor } from "../cast/register.ts";
import { readAccessories, wearing } from "./accessories.ts";
import { readBearing } from "./gestures.ts";
import { MAKEUP, readMakeup } from "./makeup.ts";
import type { FigureUserOverrides } from "./profile.ts";
import type { FigureSpec } from "./spec.ts";

/** Read removable styling at display time, also for existing profiles. Keep
 * it out of the measured body, the portrait fit and the saved reading. */
export function presentFigure(
  body: FigureSpec,
  anchor: CastAnchor,
  appearance: string,
  edits?: FigureUserOverrides,
): FigureSpec {
  const text = [anchor.face, anchor.eyes, anchor.skin, anchor.hair, appearance].join("\n");
  const bearing = edits?.bearing ?? readBearing(anchor.personality);
  const cosmetics = edits?.makeup ?? readMakeup(text);
  const accessories = wearing(readAccessories(text), edits?.accessories);
  return {
    ...body,
    ...(bearing ? { bearing } : {}),
    ...(Object.keys(accessories).length ? { accessories } : {}),
    ...(cosmetics ? { makeup: { ...MAKEUP.None, ...cosmetics } } : {}),
  };
}
