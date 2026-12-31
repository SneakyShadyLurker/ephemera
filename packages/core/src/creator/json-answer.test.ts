import { expect, it } from "vitest";
import { cpuMs } from "../../test-fixtures/cpu.ts";
import { readJsonAnswer } from "./json-answer.ts";

const value = { summary: "A pier at dusk.", items: [{ caption: "A keeper." }] };
const json = JSON.stringify(value);

it("reads a writer's JSON bare, in a code fence and one closing brace short", () => {
  for (const raw of [
    json,
    `\`\`\`json\n${json}\n\`\`\``,
    `\`\`\`\n${json}\`\`\`\n`,
    json.slice(0, -1),
  ])
    expect(readJsonAnswer(raw), raw).toEqual(value);
  for (const raw of ["", "a keeper on a pier", "```", json.slice(0, -2)])
    expect(readJsonAnswer(raw), raw).toBeUndefined();
});

it("reads a fence before a long blank run in linear time", () => {
  const run = " ".repeat(200_000);
  const { result, ms } = cpuMs(() => readJsonAnswer(`\`\`\`json${run}x`));
  expect(result).toBeUndefined();
  expect(ms).toBeLessThan(1_000);
});
