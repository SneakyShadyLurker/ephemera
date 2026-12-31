import { parseCardAnswer } from "@ephemera/core";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { expect, it } from "vitest";
import { CardHeading } from "./CardLayout.tsx";
import { ShowcaseText } from "./CardText.tsx";

const HOSTILE = [
  "![portrait](https://evil.example/pixel.png)",
  "[a door](https://evil.example/door)",
  '<img src="https://evil.example/x.png" onerror="alert(1)">',
  '<a href="https://evil.example">raw link</a>',
  "<script>alert(1)</script>",
].join("\n\n");
const tags = ["backgroundstory", "appearance", "personality", "vocabulary"];
const ANSWER = [
  "<name>Ada Reed</name>",
  `<description><ada_reed>${tags.map((tag) => `<${tag}>${HOSTILE}</${tag}>`).join("")}</ada_reed></description>`,
  `<firstMessage>${HOSTILE}</firstMessage>`,
  `<creatorNotes>${HOSTILE}</creatorNotes>`,
].join("\n");

it("shows a card's hostile text inert: no image, link, script or handler", async () => {
  const answer = parseCardAnswer(ANSWER);
  const page = (
    <>
      <CardHeading name={answer.name.text} tagline={answer.creatorNotes.text} />
      <ShowcaseText kind="subject" answer={answer} tokens={[]} phone={false} />
    </>
  );
  // A first render waits for the lazy Markdown renderer to load.
  await prerender(page);
  const out = renderToStaticMarkup(page);
  expect(out).toContain("evil.example/door");
  expect(out).not.toMatch(/<(img|a|script|iframe)\b/i);
  expect(out).not.toMatch(/<[^>]*\s(href|src|on\w+)=/i);
});
