import { AREAS, SPECS } from "../../e2e/areas.ts";

/** Dependencies and compiler configuration: they reach every test. */
const EVERYTHING = /(^|\/)(package\.json|tsconfig[^/]*\.json)$|^bun\.lock$/;

/** What no browser flow depends on: prose, unit tests, tooling, deployment. */
const NO_BROWSER = [
  /\.md$/,
  /^docs\//,
  /\.test\.tsx?$/,
  // The fakes the mock servers of e2e/support are built from do reach a browser.
  /^apps\/server\/test\/(?!(fake-(upstream|comfyui)|image-fixtures|test-workflows)\.ts$|fixtures\/workflows\/)/,
  // The mock ComfyUI's workflow files come from the core fixtures.
  /^packages\/core\/test-fixtures\/(?!workflows\/)/,
  /^(scripts|infra)\//,
  /^e2e\/areas\.ts$/,
  /^vitest\.config\.ts$/,
];

export interface Plan {
  /** Whether the figure project runs: it takes most of the unit suite's time, the others seconds. */
  figure: boolean;
  specs: "all" | string[];
}

const owns = (source: readonly string[], path: string) =>
  source.some((prefix) => path.startsWith(prefix));

/** The tests a change calls for, from its repository paths, deleted ones included. */
export function planFor(changed: readonly string[]): Plan {
  const everything = changed.some((path) => EVERYTHING.test(path));
  const figure =
    everything ||
    changed.some((path) => path === "vitest.config.ts" || owns(AREAS.figure.source, path));
  if (everything) return { figure, specs: "all" };
  const specs = new Set<string>();
  for (const path of changed) {
    if (NO_BROWSER.some((pattern) => pattern.test(path))) continue;
    const spec = /^e2e\/([^/]+\.spec\.ts)$/.exec(path)?.[1];
    if (spec !== undefined) {
      // A deleted spec has left the table with its file.
      if (SPECS.includes(spec)) specs.add(spec);
      continue;
    }
    const areas = Object.values(AREAS).filter(({ source }) => owns(source, path));
    if (areas.length === 0) return { figure, specs: "all" };
    for (const area of areas) for (const name of area.specs) specs.add(name);
  }
  return { figure, specs: [...specs].sort() };
}
