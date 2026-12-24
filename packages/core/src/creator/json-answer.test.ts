import { describe, expect, it } from "vitest";
import { cpuMs } from "../../test-fixtures/cpu.ts";
import { readJsonAnswer } from "./json-answer.ts";

describe("a writer's JSON answer", () => {
  const value = { summary: "A pier at dusk.", items: [{ caption: "A keeper." }] };
  const json = JSON.stringify(value);

  it("reads the answer bare, in a code fence and one closing brace short", () => {
    expect(readJsonAnswer(json)).toEqual(value);
    expect(readJsonAnswer(`  ${json}\n`)).toEqual(value);
    for (const open of ["```json\n", "```JSON\n", "```\n", "```json", "```json  \n\n"]) {
      expect(readJsonAnswer(`${open}${json}\n\`\`\``)).toEqual(value);
      expect(readJsonAnswer(`\n${open}${json}\`\`\`\n`)).toEqual(value);
      expect(readJsonAnswer(`${open}${json.slice(0, -1)}\n\`\`\``)).toEqual(value);
    }
    expect(readJsonAnswer(json.slice(0, -1))).toEqual(value);
  });

  it("gives nothing for text that is not JSON, a lone fence or a fence left open", () => {
    for (const raw of [
      "",
      "a keeper on a pier",
      "```",
      "``````",
      "```json\n```",
      `\`\`\`json\n${json}`,
      `${json}\n\`\`\``,
      json.slice(0, -2),
    ]) {
      expect(readJsonAnswer(raw), raw).toBeUndefined();
    }
  });

  it("reads an opening fence before a long blank run in time that grows with its length", () => {
    // A pattern with a lazy middle between blank runs took seconds on 5,000 blanks and minutes on 20,000.
    for (const blank of [" ", "\n", " \n\t"]) {
      const run = blank.repeat(200_000);
      const { result, ms } = cpuMs(() => [
        readJsonAnswer(`\`\`\`json${run}x`),
        readJsonAnswer(`\`\`\`json${run}${json}${run}\`\`\``),
      ]);
      expect(result).toEqual([undefined, value]);
      expect(ms).toBeLessThan(1_000);
    }
  });
});
