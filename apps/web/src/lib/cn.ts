import { createCn } from "cn/config";
import { TEXT_SIZES } from "./cn-sizes.ts";

export { TEXT_SIZES };

/**
 * Class merging that knows Ephemera's type scale. Without it, `text-ui`
 * reads as a text color and a later `text-reed` silently drops it.
 * Vite builds replace this module with build-time compiled tables (`cn/engine`)
 * so the runtime config compiler is never shipped to the browser.
 */
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: TEXT_SIZES }] } },
});
