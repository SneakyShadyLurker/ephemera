import { describe, expect, it } from "vitest";
import { keyboardTracker } from "./soft-keyboard.ts";

const PORTRAIT = { width: 402, height: 714 };
const OVER_KEYS = { width: 402, height: 384 };

describe("telling an on-screen keyboard by the page's height", () => {
  it("is up while the page is far shorter than it has been, and gone when it grows back", () => {
    const keyboard = keyboardTracker(PORTRAIT);
    expect(keyboard.open()).toBe(false);
    keyboard.resized(OVER_KEYS, true);
    expect(keyboard.open()).toBe(true);
    keyboard.resized(PORTRAIT, true);
    expect(keyboard.open()).toBe(false);
  });

  it("takes neither the browser's folding toolbar nor a hardware keyboard's bar for one", () => {
    const keyboard = keyboardTracker({ width: 402, height: 754 });
    keyboard.resized(PORTRAIT, true);
    expect(keyboard.open()).toBe(false);
    keyboard.resized({ width: 402, height: 660 }, true);
    expect(keyboard.open()).toBe(false);
  });

  it("a page that shortens with no field in focus is a shorter page", () => {
    const keyboard = keyboardTracker({ width: 1280, height: 900 });
    keyboard.resized({ width: 1280, height: 650 }, false);
    expect(keyboard.open()).toBe(false);
    // Typing starts at that height, and nothing about the page changes.
    keyboard.resized({ width: 1280, height: 650 }, true);
    expect(keyboard.open()).toBe(false);
  });

  it("a page turned on its side is short without one", () => {
    const keyboard = keyboardTracker(PORTRAIT);
    keyboard.resized({ width: 874, height: 338 }, false);
    expect(keyboard.open()).toBe(false);
    keyboard.resized({ width: 874, height: 46 }, true);
    expect(keyboard.open()).toBe(true);
  });

  it("turned while typing, it stays up through its own changes of height until the page grows for good", () => {
    const keyboard = keyboardTracker(PORTRAIT);
    keyboard.resized(OVER_KEYS, true);
    for (const height of [46, 47, 76, 60]) {
      keyboard.resized({ width: 874, height }, true);
      expect(keyboard.open(), String(height)).toBe(true);
    }
    keyboard.resized({ width: 874, height: 338 }, true);
    expect(keyboard.open()).toBe(false);
    // Turned back: the page's full height there is known.
    keyboard.resized({ width: 874, height: 46 }, true);
    keyboard.resized(OVER_KEYS, true);
    expect(keyboard.open()).toBe(true);
  });
});
