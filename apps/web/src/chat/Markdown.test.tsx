import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.tsx";

const render = (text: string, streaming = false) =>
  renderToStaticMarkup(<Markdown streaming={streaming}>{text}</Markdown>);
/** A streamed render without the per-word fade spans. */
const streamed = (text: string) =>
  render(text, true)
    .replace(/<span data-sd-animate[^>]*>([^<]*)<\/span>/g, "$1")
    .replace(/ data-sd-animated="true"/g, "");
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

/** Untrusted text (PRINCIPLES.md 3): nothing it contains may load, run or navigate. */
describe("untrusted text", () => {
  it.each([
    "<script>alert(1)</script>",
    '<img src="x" onerror="alert(1)">',
    '<iframe src="https://evil.example"></iframe>',
    "<style>body{display:none}</style>",
    '<div onclick="alert(1)">hi</div>',
    '<span data-cue onclick="alert(1)">z</span>',
    "[x](javascript:alert(1))",
    "[x](data:text/html,<script>1</script>)",
    "[write](mailto:keeper@example.org)",
    "![dot](data:image/png;base64,iVBORw0KGgo=)",
    "![avatar](/avatars/1.png)",
    ':rose[kiss]{#x .y onclick="alert(1)" style="color:red"}',
  ])("renders %s inert", (text) => {
    for (const out of [render(`Before ${text} after`), render(`Before ${text}`, true)]) {
      expect(out).not.toMatch(/<(script|img|iframe|style|a)\b/i);
      expect(out).not.toMatch(/<[^>]*\s(on\w+|href|src|id)=/i);
    }
  });

  it("shows a link's and an image's address as text", () => {
    const out = render(
      "[the board](https://harbour.example/crossings) [map][m] ![a lantern](https://images.example/lantern.png)\n\n[m]: https://maps.example/river",
    );
    for (const address of ["harbour.example/crossings", "maps.example/river", "lantern.png"])
      expect(out).toContain(address);
    expect(out).not.toMatch(/<a\b|<img\b/);
  });

  it("does not hang on a hostile length or nesting", () => {
    const before = process.cpuUsage();
    expect(render(`"It's ${"word ".repeat(90_000)}"`).split("word")).toHaveLength(90_001);
    expect(render(`${":::x\n".repeat(5_000)}text`)).toContain("text");
    render(":rose[a ".repeat(3_000), true);
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1_000).toBeLessThan(8_000);
  });
});

describe("prose", () => {
  it("keeps line breaks, actions and typographic quotes, not inside code", () => {
    const out = render('*She looks up.*\n"It\'s late."\n\nThe fire cracks.');
    expect(out).toMatch(/<em>She looks up\.<\/em><br\/?>/);
    expect(textOf(out)).toContain("“It’s late.”");
    expect(out.match(/<p\b/g)).toHaveLength(2);
    expect(render('```\nsay "a"\nline\n```')).not.toMatch(/<br|“/);
  });

  it("shows no raw marker while it streams", () => {
    for (const [partial, shown] of [
      ["The **river", "The river"],
      ["She said *wait", "She said wait"],
      ['"Come in." *', "“Come in.”"],
      ["*leans in and :ro", "leans in and"],
      ["*leans in and :rose[", "leans in and"],
      [":mist[a :rose[b](c", "a b"],
      ["Rain falls.\n\nKate (25): ", "Rain falls."],
      ["Kate (25): *nods* :tho", "Kate (25): nods"],
      ["She grins :D", "She grins :D"],
    ] as const)
      expect(textOf(streamed(partial))).toBe(shown);
    expect(textOf(streamed(":gold[my lov [link](http://x"))).not.toContain("streamdown:");
  });

  it("pins remend to the version streamdown depends on", () => {
    const remend = (manifest: string) =>
      JSON.parse(readFileSync(manifest, "utf8")).dependencies.remend;
    const streamdown = dirname(fileURLToPath(import.meta.resolve("streamdown")));
    expect(remend(join(import.meta.dirname, "../../package.json"))).toBe(
      remend(join(streamdown, "../package.json")),
    );
  });
});

describe("highlights", () => {
  it.each([
    ["*leans in and :rose[kisses his neck]*", 'and <span data-tone="rose">kisses his neck</span>'],
    ["> Mara, :sage[shy], at the stop", '<span data-tone="sage">shy</span>'],
    [":rose[*slides closer*]", '<span data-tone="rose"><em>slides closer</em></span>'],
    [
      ":mist[Rain as she :rose[kisses him].]",
      '<span data-tone="mist">Rain as she <span data-tone="rose">kisses him</span>.</span>',
    ],
  ])("marks %s", (text, html) => {
    expect(render(text)).toContain(html);
  });

  it("shows one from its first streamed word, without closing it in the next paragraph", () => {
    expect(streamed("*leans in and :rose[slides her")).toContain('data-tone="rose">slides her</');
    expect(textOf(streamed(":rose[left open\n\nThe next paragraph goes on."))).toMatch(
      /goes on\.$/,
    );
  });

  it.each([
    "They watched Re:Zero all night.",
    "A :red[warning] sign.",
    "A :rose by any name.",
    "::note[hello]",
    ":gold[a :x[hi]{.c}]",
  ])("leaves %s as it was written", (text) => {
    const out = render(text);
    expect(out).not.toContain("data-tone");
    expect(textOf(out)).toBe(text);
  });

  it("leaves one in code, and the reply after a stray container line, as they are", () => {
    expect(render("`:rose[kiss]`")).toContain(":rose[kiss]");
    expect(render(":::scene\n\n*She walks in.*")).toContain("<em>She walks in.</em>");
  });
});

describe("the scene's voices", () => {
  it.each([
    ["“Wow?” she asks.", "“Wow?”"],
    ["„Wow?“ she asks.", "„Wow?“"],
    ["«Wow?» she asks.", "«Wow?»"],
    ['*smiles*"Hello," she says.', "“Hello,”"],
    ['She waits. "...Why?"', "“…Why?”"],
    ["“She said :rose[“darling”]”", '“She said <span data-tone="rose">“darling”</span>”'],
  ])("set speech apart in %s", (text, speech) => {
    expect(render(text)).toContain(`<span data-voice="speech">${speech}</span>`);
  });

  it("start no speech at an apostrophe, in an action or in a quote block", () => {
    for (const text of ["It's late", '*mouths "no"* and leaves', '> Kate (25): "Hi" she says'])
      expect(render(text)).not.toMatch(/data-voice="speech"|data-cue/);
  });

  it("set a cue and a thought apart, as soon as their text streams in", () => {
    const cue = streamed('Kate (25): "Hi');
    expect(cue).toMatch(/<p data-scene-line="cue"><span data-cue=""><span data-cue-name="">Kate</);
    expect(textOf(cue)).toBe("Kate (25): “Hi");
    const thought = render("Kate (25): :thought[oh wow]");
    expect(thought).toContain('<p data-scene-line="thought">');
    expect(thought).toContain('<span data-voice="thought">oh wow</span>');
    expect(render("Note: the gate is closed.")).not.toContain("data-cue");
  });

  it("name who is present, only in the present block", () => {
    const names = (text: string) =>
      [...render(text).matchAll(/<span data-present-name="">([^<]*)</g)].map(([, name]) => name);
    expect(names("> present:\n> Mara O'Neil, 18, :rose[shy]\n> Kate, 20")).toEqual([
      "Mara O’Neil",
      "Kate",
    ]);
    for (const text of ["> Location: Mara's flat, late", "> present: none", "Mara, 18, waits."])
      expect(names(text)).toEqual([]);
  });
});
