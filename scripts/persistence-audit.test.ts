import { expect, it } from "vitest";
import {
  auditBuild,
  auditDependencies,
  auditSource,
  BROWSER_RULES,
  HTML_RULES,
  PERSISTENCE_RULES,
  SERVER_RULES,
} from "./persistence-audit.ts";

const passes = (rules: typeof BROWSER_RULES, code: string) =>
  auditSource("x.ts", code, rules).length === 0;

it("flags each way browser code could keep or send chat text", () => {
  const code = [
    "localStorage.setItem('draft', text)",
    "sessionStorage.getItem('x')",
    "indexedDB.open('chat')",
    "document.cookie = 'a=b'",
    "await caches.open('v1')",
    "navigator.serviceWorker.register('/sw.js')",
    "navigator['storage'].persist()",
    "window.name = JSON.stringify(messages)",
    "history.replaceState({ messages }, '')",
    "location.hash = draft",
    "const go = useNavigate(); go({ search: { q: draft } })",
    "navigate({ to: '/', search: { draft } })",
    "<Link onClick={() => x()} search={{ q: draft }}>",
    "document.title = message.text",
    "import { persist } from 'zustand/middleware'",
    "createRouter({ routeTree, scrollRestoration: true })",
    "URL.createObjectURL(blob)",
    "a.setAttribute('download', name)",
    "await navigator.share({ text: draft })",
    "await window.fetch('/api/chat')",
    "navigator.sendBeacon('/api/log', body)",
    "window.open('/auth/renewed')",
  ];
  expect(code.filter((line) => passes(BROWSER_RULES, line))).toEqual([]);
  expect(passes(BROWSER_RULES, "if (document.title === 'x') createStore(() => ({}))")).toBe(true);
});

it("keeps files and the database out of server code, and chat out of the persistence module", () => {
  const writes = [
    "import { writeFile } from 'node:fs/promises'",
    "const fs = await import('node:fs')",
    "await Bun.write('/tmp/chat.json', body)",
    "import { Database } from 'bun:sqlite'",
    "import { drizzle } from 'drizzle-orm/bun-sqlite'",
    "const dir = tmpdir()",
    "await sharp(bytes).png().toFile('/data/portrait.png')",
  ];
  expect(writes.filter((line) => passes(SERVER_RULES, line))).toEqual([]);
  expect(passes(PERSISTENCE_RULES, "import { Database } from 'bun:sqlite'")).toBe(true);
  const chat = [
    "import type { ChatTurn } from '@ephemera/core'",
    "import { thing } from './chat'",
    "await Bun.write(file, JSON.stringify(card))",
  ];
  expect(chat.filter((line) => passes(PERSISTENCE_RULES, line))).toEqual([]);
});

it("flags an unreviewed dependency and a stale review", () => {
  const manifest = { dependencies: { react: "^19", "new-lib": "^1", core: "workspace:*" } };
  const findings = auditDependencies({ "package.json": manifest }, { react: {}, "old-lib": {} });
  expect(findings.map(({ problem }) => problem)).toEqual([
    "dependency new-lib has no persistence review",
    "stale entry old-lib",
  ]);
});

it("flags a service worker in the build and inline code in an HTML entry", () => {
  expect(auditBuild([{ path: "dist/sw.js", text: "" }])).toHaveLength(1);
  expect(auditBuild([{ path: "dist/index.js", text: "console.log(1)" }])).toEqual([]);
  expect(passes(HTML_RULES, "<script>window.x = 1</script>")).toBe(false);
  expect(passes(HTML_RULES, '<button onclick="go()">Go</button>')).toBe(false);
  expect(passes(HTML_RULES, '<script type="module" src="/src/main.tsx"></script>')).toBe(true);
});
