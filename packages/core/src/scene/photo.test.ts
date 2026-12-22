import { describe, expect, it } from "vitest";
import { photoMention } from "./index.ts";

describe("photoMention", () => {
  it.each([
    "Send me a selfie?",
    "*She takes a mirror-selfie and hits send.*",
    "SELFIES, now",
    ":rose[selfie] incoming",
  ])("reads a selfie in %j", (text) => {
    expect(photoMention([text])).toBe("selfie");
  });

  it.each([
    "Got a photo for me?",
    "Here are the photos.",
    "She sends a pic.",
    "an old photograph of the harbour",
    "He photographed her by the pier.",
    "a Polaroid on the fridge",
    "Schick mir ein Foto!",
    "Take a picture of the view for me.",
    "I'll send you some pictures later",
    "She attached an image.",
    "There is a picture of her on the desk.",
  ])("reads a photo in %j", (text) => {
    expect(photoMention([text])).toBe("photo");
  });

  it.each([
    "",
    "She waits by the window.",
    "Picture it: the two of us.",
    "I'll show you how I picture you.",
    "Do you get the picture?",
    "Let me show you the bigger picture.",
    "The image of him would not leave her.",
    "She is the picture of health.",
    "She straightens the photo frame and the picture book.",
    "The photographer photocopies a topic about telephotography.",
    "He took his time. Pictures hung on the wall.",
    "I see the bigger picture now. I took my time.",
    "She adjusts the picture frame he took down.",
    "Picture it. My friend took me on stage.",
    "Picture this, my friend took me on stage.",
  ])("reads none in %j", (text) => {
    expect(photoMention([text])).toBeNull();
  });

  it("leaves out the Location line that opens a reply, and nothing after it", () => {
    expect(photoMention(["> Location: Mia's photo room, dusk\n\nShe smiles."])).toBeNull();
    expect(photoMention(["Location: photo room, dusk"])).toBeNull();
    expect(photoMention(["> Location: the pier, dusk\n\nShe sends a photo."])).toBe("photo");
  });

  it("keeps a requested selfie through a delivery notice", () => {
    expect(photoMention([])).toBeNull();
    expect(photoMention(["Send me a selfie", "*She lifts her phone and smiles.*"])).toBe("selfie");
    expect(photoMention(["Send me a selfie", "*The photo arrives.*"])).toBe("selfie");
    expect(photoMention(["Hi", "*The photo arrives.*"])).toBe("photo");
  });

  it("follows a later capture in the same turn or the reply", () => {
    const reply = "Instead, she sends the photo her friend took of her on stage.";
    expect(photoMention(["Send me a selfie?", reply])).toBe("photo");
    expect(photoMention([`She skips the selfie. ${reply}`])).toBe("photo");
    expect(photoMention(["An old photo, then a selfie."])).toBe("selfie");
    expect(photoMention(["A selfie, a photo, then a mirror selfie."])).toBe("selfie");
    expect(photoMention(["She takes a picture of herself in the mirror with her phone."])).toBe(
      "photo",
    );
  });

  it.each([
    "Here’s the picture my friend took of me on stage instead.",
    "Here is an image taken at the concert.",
    "The pictures she snapped at the pier.",
  ])("recognises the capture after the noun in %j, even after a selfie request", (reply) => {
    expect(photoMention([reply])).toBe("photo");
    expect(photoMention(["Send me a selfie?", reply])).toBe("photo");
  });

  it("stays quick on a long hostile text", () => {
    const text = `${"take picture it ".repeat(20_000)}${"send ".repeat(20_000)}`;
    const started = performance.now();
    expect(photoMention([text])).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
