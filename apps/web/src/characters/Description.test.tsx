import { SCENARIO_BLOCKS } from "@ephemera/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DescriptionField } from "./Description.tsx";

// No review runs in a static render: the field's host shows its editor.
vi.mock("../rework/ReviewField.tsx", () => ({
  ReviewField: ({ children }: { children: unknown }) => children,
}));

const MARA =
  "<mara_voss>\n<backgroundstory>\nBorn in Testtown.\n</backgroundstory>\n<vocabulary>Short.</vocabulary>\n</mara_voss>";
const BO = "<bo_lind><appearance>Broad <b>and</b> tall.</appearance></bo_lind>";

/** The field as the sheet renders it on arrival: its text boxes by accessible name, and what stands around them. */
function render(value: string, props: { name?: string; locked?: boolean } = {}) {
  const markup = renderToStaticMarkup(
    <DescriptionField
      value={value}
      name={props.name ?? "Mara"}
      locked={props.locked ?? false}
      onChange={() => {}}
    />,
  );
  const plain = (html: string) =>
    html
      .replace(/<[^>]*>/g, "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">");
  const named = (id: string) =>
    plain(new RegExp(`<(\\w+) id="${id}"[^>]*>(.*?)</\\1>`, "s").exec(markup)?.[2] ?? "");
  const boxes = [...markup.matchAll(/<textarea([^>]*)>(.*?)<\/textarea>/gs)].map((match) => {
    const attributes = match[1] ?? "";
    const ids = /aria-labelledby="([^"]+)"/.exec(attributes)?.[1];
    const label = /<label for="field-description"[^>]*>(.*?)<\/label>/s.exec(markup)?.[1];
    return [
      ids === undefined ? label : ids.split(" ").map(named).join(" "),
      // A text area drops one leading line break, so the markup writes it twice.
      plain(match[2] ?? "").replace(/^\n/, ""),
    ];
  });
  return {
    boxes,
    headings: [...markup.matchAll(/<h3[^>]*>(.*?)<\/h3>/gs)].map((match) => match[1]),
    choice: [...markup.matchAll(/data-slot="radio-segment"/g)].length,
    text: plain(markup),
  };
}

describe("DescriptionField", () => {
  it("opens a subject's description on its parts as titled prose, without tags", () => {
    const { boxes, headings, choice } = render(MARA);
    expect(boxes).toEqual([
      ["Background", "Born in Testtown."],
      ["Voice", "Short."],
    ]);
    expect(headings).toEqual([]);
    expect(choice).toBe(2);
  });

  it("groups several subjects under their names, which lead their fields' names", () => {
    const { boxes, headings } = render(`${MARA}\n${BO}`);
    expect(headings).toEqual(["Mara Voss", "Bo Lind"]);
    expect(boxes).toEqual([
      ["Mara Voss Background", "Born in Testtown."],
      ["Mara Voss Voice", "Short."],
      ["Bo Lind Appearance", "Broad <b>and</b> tall."],
    ]);
  });

  it("names a Scenario's four blocks", () => {
    const text = SCENARIO_BLOCKS.map((name) => `<${name}>About ${name}.</${name}>`).join("\n");
    expect(render(text).boxes).toEqual(SCENARIO_BLOCKS.map((name) => [name, `About ${name}.`]));
  });

  it("shows other text as the one raw field, with no choice", () => {
    for (const text of ["Ada keeps the archive.", "", `Ada.\n${MARA}`]) {
      const { boxes, choice } = render(text);
      expect(boxes).toEqual([["Description", text]]);
      expect(choice).toBe(0);
    }
  });

  it("shows the raw text while an AI Rework holds the sheet", () => {
    const { boxes, choice } = render(MARA, { locked: true });
    expect(boxes).toEqual([["Description", MARA]]);
    expect(choice).toBe(0);
  });

  it("says who it describes by name, never by macro", () => {
    expect(render("Ada.", { name: "Ada Reed" }).text).toContain("Who Ada Reed is.");
    expect(render(MARA).text).not.toContain("{{char}}");
  });
});
