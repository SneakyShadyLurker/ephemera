import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gunzipSync, gzipSync } from "node:zlib";
import { PROXY_KEY_HEADER } from "@ephemera/server/boundary";
import { BUILD_REVISION } from "@ephemera/server/build";
import { DEFAULT_PORT } from "@ephemera/server/config";
import { BOUND_USER_HEADER, USER_HEADER } from "@ephemera/server/identity";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { compileToSource, mergeConfigs } from "cn/compiler";
import { defaultConfig } from "cn/config";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { TEXT_SIZES } from "./src/lib/cn-sizes.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const DEV_PORT = 5173;

/**
 * The router package with a lazy route component that never reloads the tab
 * (src/app/router-package.ts). Every import of the package resolves there,
 * except that module's own.
 */
const routerPackage = fileURLToPath(new URL("./src/app/router-package.ts", import.meta.url));
const routerWithoutReload: Plugin = {
  name: "ephemera:router-without-reload",
  enforce: "pre",
  resolveId(source, importer) {
    if (source !== "@tanstack/react-router" || importer === routerPackage) return null;
    return routerPackage;
  },
};

/**
 * Replaces `src/lib/cn.ts` with precompiled merge tables (`cn/engine`) in Vite
 * builds so the browser never downloads or executes `cn/config`'s runtime
 * compiler and class-group definitions.
 */
const cnEntry = fileURLToPath(new URL("./src/lib/cn.ts", import.meta.url));
const streamdownCnEntry = fileURLToPath(
  new URL("./src/chat/tailwind-merge-cn.ts", import.meta.url),
);
const CN_TABLES_ID = "\0ephemera:cn-tables";
const STREAMDOWN_CN_TABLES_ID = "\0ephemera:streamdown-cn-tables";
/** Streamdown-only logical-property conflict rules; kept off app-wide `cn` so `-mr-2 ms-auto` stays intact. */
const STREAMDOWN_CN_CONFLICTS = {
  ps: ["pl", "pr"],
  pe: ["pl", "pr"],
  pl: ["ps", "pe"],
  pr: ["ps", "pe"],
  px: ["ps", "pe"],
  ms: ["ml", "mr"],
  me: ["ml", "mr"],
  ml: ["ms", "me"],
  mr: ["ms", "me"],
  mx: ["ms", "me"],
  "border-w-s": ["border-w-l", "border-w-r"],
  "border-w-e": ["border-w-l", "border-w-r"],
  "border-w-l": ["border-w-s", "border-w-e"],
  "border-w-r": ["border-w-s", "border-w-e"],
  "border-w-x": ["border-w-s", "border-w-e"],
  start: ["left", "right"],
  end: ["left", "right"],
  left: ["start", "end"],
  right: ["start", "end"],
  "inset-x": ["start", "end"],
};

const compiledCn: Plugin = {
  name: "ephemera:compiled-cn",
  enforce: "pre",
  resolveId(source) {
    if (source === CN_TABLES_ID || source === STREAMDOWN_CN_TABLES_ID) return source;
    return null;
  },
  load(id) {
    if (id === CN_TABLES_ID) {
      return compileToSource(
        mergeConfigs(defaultConfig(), {
          extend: { classGroups: { "font-size": [{ text: TEXT_SIZES }] } },
        }),
      );
    }
    if (id === STREAMDOWN_CN_TABLES_ID) {
      return compileToSource(
        mergeConfigs(defaultConfig(), {
          extend: { conflictingClassGroups: STREAMDOWN_CN_CONFLICTS },
        }),
      );
    }
    if (id === cnEntry) {
      return [
        'import { createCn } from "cn/engine";',
        `import tables from ${JSON.stringify(CN_TABLES_ID)};`,
        'export { TEXT_SIZES } from "./cn-sizes.ts";',
        "export const cn = createCn(tables);",
      ].join("\n");
    }
    if (id === streamdownCnEntry) {
      return [
        'import { createCn } from "cn/engine";',
        `import tables from ${JSON.stringify(STREAMDOWN_CN_TABLES_ID)};`,
        "const merge = createCn(tables);",
        "export const extendTailwindMerge = () => merge;",
        "export const twMerge = merge;",
      ].join("\n");
    }
    return null;
  },
};

const COMPRESSIBLE = /\.(js|css|svg|wasm)$/;
const MIN_COMPRESS_BYTES = 1_024;
/** Kept zipped in the repository, and sent so that the browser unzips them beside the page's own work. */
const ZIPPED = /\.gnm$/;

/**
 * Emits `.br` and `.gz` sidecars for built assets so the server serves
 * precompressed bytes (`serveStatic({ precompressed: true })`) with zero
 * runtime compression cost. HTML entries stay uncompressed because `userShell`
 * rewrites them per request. Assets that are kept zipped get the reverse:
 * their plain bytes, for a browser that asks for no compression.
 */
const precompressAssets: Plugin = {
  name: "ephemera:precompress-assets",
  apply: "build",
  async writeBundle({ dir }) {
    // The launcher stages builds outside dist, beside the running app.
    if (!dir) this.error("Expected a web build output directory");
    const assetsDir = join(dir, this.environment.config.build.assetsDir);
    // Ship the asset provenance alongside the public third-party licences.
    await copyFile(
      new URL("./src/figure/assets/NOTICE", import.meta.url),
      join(dir, "licences", "Figure.txt"),
    );
    const entries = await readdir(assetsDir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries
        .filter((entry) => ZIPPED.test(entry.name))
        .map(async (entry) => {
          const full = join(assetsDir, entry.name);
          const zipped = await readFile(full);
          await Promise.all([writeFile(`${full}.gz`, zipped), writeFile(full, gunzipSync(zipped))]);
        }),
    );
    await Promise.all(
      entries
        .filter((entry) => entry.isFile() && COMPRESSIBLE.test(entry.name))
        .map(async (entry) => {
          const full = join(assetsDir, entry.name);
          const raw = await readFile(full);
          if (raw.byteLength < MIN_COMPRESS_BYTES) return;
          const br = brotliCompressSync(raw, {
            params: {
              [constants.BROTLI_PARAM_QUALITY]: entry.name.endsWith(".wasm") ? 6 : 11,
              [constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
            },
          });
          const gz = gzipSync(raw, { level: 9 });
          await Promise.all([
            br.byteLength < raw.byteLength ? writeFile(`${full}.br`, br) : Promise.resolve(),
            gz.byteLength < raw.byteLength ? writeFile(`${full}.gz`, gz) : Promise.resolve(),
          ]);
        }),
    );
  },
};

/** Has the development server send zipped assets as the built one's sidecars are sent. */
const sendZipped: Plugin = {
  name: "ephemera:send-zipped",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const { pathname, searchParams } = new URL(request.url ?? "/", "http://localhost");
      // With `?url` or `?import` it is asked for its address, as a module.
      if (ZIPPED.test(pathname) && searchParams.size === 0) {
        response.setHeader("Content-Encoding", "gzip");
      }
      next();
    });
  },
};

/**
 * The build the bundle is, the one the server names on every response
 * (`@ephemera/server/build`): the image passes the deployed commit as
 * `EPHEMERA_BUILD_REVISION`; elsewhere it is empty, and a server naming none
 * never asks the tab to reload. Read like the dev server's, from the
 * environment or the root `.env`, so both sides of `bun run dev` agree.
 */
function buildRevision(mode: string): string {
  const revision = loadEnv(mode, repoRoot, "EPHEMERA_").EPHEMERA_BUILD_REVISION ?? "";
  if (revision !== "" && !BUILD_REVISION.test(revision)) {
    throw new Error("EPHEMERA_BUILD_REVISION is not a build revision");
  }
  return revision;
}

export default defineConfig(({ command, mode }) => ({
  // The client gets no environment variables; secrets stay in the root .env.
  // The build revision is the one value defined into it.
  envDir: false,
  // The app shell may start just this file. Like all scripts it is served
  // no-store. Only its own response allows WebAssembly compilation.
  worker: {
    format: "es",
    rolldownOptions: { output: { entryFileNames: "assets/[name].js" } },
  },
  define: { "import.meta.env.EPHEMERA_BUILD": JSON.stringify(buildRevision(mode)) },
  // Router plugin before React, so it can split routes before JSX is compiled.
  plugins: [
    compiledCn,
    routerWithoutReload,
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    // A component the compiler would skip fails `vite build`; the dev server only
    // logs the diagnostic, so one skipped component never fails a module load.
    react({
      compiler: {
        reportDiagnostics: true,
        panicThreshold: command === "build" ? "all_errors" : "none",
      },
    }),
    tailwindcss(),
    precompressAssets,
    sendZipped,
  ],
  resolve: {
    tsconfigPaths: true,
    alias: [
      // micromark's entity decoder picks a browser build that assigns innerHTML,
      // which Trusted Types forbid; the default build decodes from a table.
      {
        find: /^decode-named-character-reference$/,
        replacement: fileURLToPath(import.meta.resolve("decode-named-character-reference")),
      },
      // Markdown passes explicit `rehypePlugins` (`rehypeInert` + `rehypeVoices`)
      // and never uses `defaultRehypePlugins.harden`.
      {
        find: /^rehype-harden$/,
        replacement: fileURLToPath(
          new URL("./src/chat/rehype-harden-disabled.ts", import.meta.url),
        ),
      },
      // Streamdown pulls in `tailwind-merge` solely for class merging; reuse the
      // build-time compiled `cn` engine already loaded in the shell.
      {
        find: /^tailwind-merge$/,
        replacement: fileURLToPath(new URL("./src/chat/tailwind-merge-cn.ts", import.meta.url)),
      },
      // Zod must be jitless before any schema exists (CSP and Trusted Types forbid
      // new Function); the wrapper sets it and re-exports Zod unchanged.
      {
        find: /^zod$/,
        replacement: fileURLToPath(new URL("./src/zod-jitless.ts", import.meta.url)),
      },
    ],
  },
  // The app, and the page the sign-in window returns to (served at /auth/renewed).
  input: {
    main: fileURLToPath(new URL("./index.html", import.meta.url)),
    renewed: fileURLToPath(new URL("./auth/renewed.html", import.meta.url)),
  },
  // Every asset stays a same-origin file: the CSP allows no data: URLs.
  build: {
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    target: ["chrome130", "safari18.4"],
    cssTarget: ["chrome130", "safari18.4"],
  },
  server: command === "serve" ? devServer(loadEnv(mode, repoRoot, "EPHEMERA_")) : {},
}));

/**
 * In production SWAG injects the proxy key and `Remote-User`; in development
 * the Vite proxy does, from the ignored root `.env`, as one development user
 * (`EPHEMERA_DEV_USER`, `dev` by default), and binds requests to that user.
 */
function devServer(env: Record<string, string>) {
  const {
    EPHEMERA_PROXY_KEY,
    EPHEMERA_DEV_USER = "dev",
    EPHEMERA_PORT = String(DEFAULT_PORT),
  } = env;
  if (!EPHEMERA_PROXY_KEY) {
    throw new Error("Set EPHEMERA_PROXY_KEY in the root .env");
  }
  return {
    port: DEV_PORT,
    strictPort: true,
    // The proxy adds user credentials, so no other local origin may read its responses.
    cors: false,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${EPHEMERA_PORT}`,
        // The dev shell names no user, so its tab is unbound: the proxy binds every request.
        headers: {
          [PROXY_KEY_HEADER]: EPHEMERA_PROXY_KEY,
          [USER_HEADER]: EPHEMERA_DEV_USER,
          [BOUND_USER_HEADER]: EPHEMERA_DEV_USER,
        },
      },
    },
  };
}
