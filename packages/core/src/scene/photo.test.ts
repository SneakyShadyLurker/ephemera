import { describe, expect, it } from "vitest";
import { photoMention } from "./photo.ts";

describe("photoMention", () => {
  it.each(["Send me a selfie?", "SELFIES, now", "An old photo, then a selfie."])(
    "reads a selfie in %j",
    (text) => {
      expect(photoMention([text])).toBe("selfie");
    },
  );

  it.each([
    "She sends a pic.",
    "Schick mir ein Foto!",
    "Take a picture of the view for me.",
    "There is a picture of her on the desk.",
    "Here’s the picture my friend took of me on stage instead.",
    "> Location: the pier, dusk\n\nShe sends a photo.",
  ])("reads a photo in %j", (text) => {
    expect(photoMention([text])).toBe("photo");
  });

  it.each([
    "She waits by the window.",
    "Picture it: the two of us.",
    "Let me show you the bigger picture.",
    "She straightens the photo frame and the picture book.",
    "The photographer photocopies a topic about telephotography.",
    "He took his time. Pictures hung on the wall.",
    "Picture this, my friend took me on stage.",
    "> Location: Mia's photo room, dusk\n\nShe smiles.",
  ])("reads none in %j", (text) => {
    expect(photoMention([text])).toBeNull();
  });

  it("keeps a requested selfie through its delivery, and follows a later capture", () => {
    expect(photoMention(["Send me a selfie", "*The photo arrives.*"])).toBe("selfie");
    expect(
      photoMention(["Send me a selfie?", "Instead, she sends the photo her friend took of her."]),
    ).toBe("photo");
  });
});
