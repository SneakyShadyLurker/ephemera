import { describe, expect, it } from "vitest";
import { runComparison } from "./compare.ts";
import { runKeeperEvaluation } from "./keeper.ts";
import type { RunDependencies } from "./transport.ts";

/*
 * The evaluation runs are paid for: neither may call without `--live`, past
 * its budget or its deadline, nor print what it sent, got or signed with.
 */

const ANSWER = "private answer";
const KEY = "private-key";

/** An upstream that answers every call, or none before the run gives up. */
function upstream(answers = true) {
  const bodies: string[] = [];
  const dependencies: RunDependencies = {
    env: { EPHEMERA_UPSTREAM_BASE_URL: "https://up.test/v1", EPHEMERA_UPSTREAM_API_KEY: KEY },
    fetch: async (_url, init) => {
      bodies.push(String(init.body));
      if (!answers)
        await new Promise((_, reject) =>
          init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: ANSWER } }],
        usage: { prompt_tokens: 7 },
      });
    },
  };
  return { bodies, dependencies };
}

describe.each([
  ["the comparison", runComparison],
  ["the keeper evaluation", runKeeperEvaluation],
] as const)("%s", (_, run) => {
  const args = ["--model", "test/model"];

  it("calls nothing unless told to go live", async () => {
    const { bodies, dependencies } = upstream();
    expect(await run(args, dependencies)).toMatchObject({ code: "offline", calls: 0 });
    expect(bodies).toEqual([]);
  });

  it.each([
    ["a plan past its budget", ["--max-calls", "1"], "call_budget_exceeded"],
    ["an unknown flag", ["--maxcalls", "1"], "invalid_arguments"],
  ])("refuses %s before any call", async (_label, more, code) => {
    const { bodies, dependencies } = upstream();
    expect(await run([...args, "--live", ...more], dependencies)).toMatchObject({ code });
    expect(bodies).toEqual([]);
  });

  it("reports numbers, never a prompt, an answer or the key", async () => {
    const { bodies, dependencies } = upstream();
    const report = await run([...args, "--live"], dependencies);
    expect(report).toMatchObject({ code: "finished", calls: bodies.length });
    expect(bodies.length).toBeGreaterThan(0);
    const printed = JSON.stringify(report);
    expect(printed).not.toContain(ANSWER);
    expect(printed).not.toContain(KEY);
    const { messages } = JSON.parse(bodies[0] ?? "{}") as { messages: { content: string }[] };
    for (const { content } of messages) expect(printed).not.toContain(content.slice(0, 40));
  });

  it("stops at its deadline", async () => {
    const { bodies, dependencies } = upstream(false);
    const report = await run([...args, "--live", "--deadline-ms", "20"], dependencies);
    expect(report).toMatchObject({ code: "overall_deadline", calls: 1 });
    expect(bodies).toHaveLength(1);
  });
});
