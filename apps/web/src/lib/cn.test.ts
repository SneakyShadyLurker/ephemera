import { expect, it } from "vitest";
import styles from "../styles.css?raw";
import { cn, TEXT_SIZES } from "./cn.ts";

// A size `cn` does not know reads as a colour, and the later text colour drops it.
it("knows every size of the theme's type scale, beside a text colour", () => {
  const theme = styles.slice(styles.indexOf("@theme inline {"));
  const sizes = [...theme.matchAll(/^\s*--text-([a-z]+(?:-[a-z]+)?):/gm)].map(([, size]) => size);
  expect(sizes).toEqual(TEXT_SIZES);
  expect(cn("text-ui text-reed", "text-meta")).toBe("text-reed text-meta");
});
