import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  defineConfig,
  loadEnv,
  mergeConfig,
  type ConfigEnv,
  type PluginOption,
  type UserConfig,
} from "vite";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { fingerprintWorkingSource } from "./scripts/release/source-fingerprint.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * JF Effect's own base Vite config for TanStack Start on Cloudflare Workers.
 *
 * Replaces @lovable.dev/vite-tanstack-config (v2.28.0). Outside Lovable's
 * sandbox that package only did what is below; everything else in it
 * (preview asset proxy, sandbox dev-server bridge, HMR gate, prerender pins,
 * build diagnostics, reachability manifest) ran only inside Lovable's editor
 * sandbox or the dev server, and is not needed to build, run or deploy.
 *
 * Kept, in the same order and with the same options:
 *  - Tailwind, tsconfig paths, TanStack Start (with the same import protection),
 *    Nitro (build only, default preset cloudflare-module), React.
 *  - VITE_* variables defined as import.meta.env.* constants.
 *  - lightningcss, the "@" alias, the React/TanStack Query dedupe and the
 *    optimizeDeps list; dev server on :: port 8080 with the same watch debounce.
 *
 * Proven equivalent by building with both configs and comparing the output
 * (docs/migration-ledger.md, "Own Vite config").
 */
type StartOptions = Parameters<typeof tanstackStart>[0];

async function jfeffectViteConfig(
  env: ConfigEnv,
  options: { tanstackStart?: StartOptions; vite?: UserConfig },
): Promise<UserConfig> {
  const { command, mode } = env;
  const isDevBuild = command === "build" && mode === "development";

  const plugins: PluginOption[] = [tailwindcss(), tsConfigPaths({ projects: ["./tsconfig.json"] })];
  plugins.push(
    tanstackStart(
      mergeConfig(
        {
          importProtection: {
            behavior: "error",
            client: { files: ["**/server/**"], specifiers: ["server-only"] },
          },
        },
        (options.tanstackStart ?? {}) as Record<string, unknown>,
      ) as StartOptions,
    ),
  );
  if (command === "build") {
    const { nitro } = await import("nitro/vite");
    plugins.push(nitro({ defaultPreset: "cloudflare-module" }));
  }
  plugins.push(viteReact());

  const define: Record<string, string> = {};
  for (const [key, value] of Object.entries(loadEnv(mode, process.cwd(), "VITE_"))) {
    define[`import.meta.env.${key}`] = JSON.stringify(value);
  }

  let config: UserConfig = {
    define,
    ...(isDevBuild
      ? {
          environments: {
            client: { define: { "process.env.NODE_ENV": JSON.stringify("development") } },
          },
          esbuild: { keepNames: true },
        }
      : {}),
    css: { transformer: "lightningcss" },
    resolve: {
      alias: { "@": `${process.cwd()}/src` },
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
      ],
      ignoreOutdatedRequests: true,
    },
    plugins,
  };
  if (options.vite) config = mergeConfig(config, options.vite);
  config = mergeConfig({ server: { host: "::", port: 8080 } }, config);
  const watch = config.server?.watch ?? {};
  const awaitWriteFinish =
    watch.awaitWriteFinish && typeof watch.awaitWriteFinish === "object"
      ? watch.awaitWriteFinish
      : {};
  return mergeConfig(config, {
    server: {
      watch: {
        ...watch,
        awaitWriteFinish: { ...awaitWriteFinish, stabilityThreshold: 1000, pollInterval: 100 },
      },
    },
  });
}

// Load all env vars (no prefix) into process.env so server routes can read
// non-VITE_ secrets like SUPABASE_SERVICE_ROLE_KEY during dev/build.
// VITE_-prefixed vars are still injected separately by jfeffectViteConfig.
const serverEnv = loadEnv(process.env.NODE_ENV ?? "development", process.cwd(), "");
Object.assign(process.env, serverEnv);

// One id per build, compiled into both the client and the server bundle. A
// running app compares its own id with the server's to notice a new publish
// (see src/lib/app-freshness.ts).
const APP_BUILD_ID =
  process.env.APP_BUILD_ID ||
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function releaseRevision(): string {
  let revision: string | undefined;
  try {
    revision = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: __dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // Source-archive publishers can pass the exact GitHub revision.
    revision = process.env.APP_RELEASE_REVISION;
  }
  return revision && /^[0-9a-f]{40}$/.test(revision) ? revision : "unknown";
}

export default defineConfig((env) =>
  jfeffectViteConfig(env, {
    tanstackStart: {
      // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
      // nitro/vite builds from this
      server: { entry: "server" },
    },
    vite: {
      define: {
        __APP_BUILD_ID__: JSON.stringify(APP_BUILD_ID),
        __APP_RELEASE_REVISION__: JSON.stringify(releaseRevision()),
        __JF_RELEASE_SOURCE__: JSON.stringify(
          process.env.NODE_ENV === "production" ? fingerprintWorkingSource(__dirname) : null,
        ),
      },
      build: {
        sourcemap: false,
        // Raise the warning threshold — large admin pages are expected.
        chunkSizeWarningLimit: 800,
        rollupOptions: {
          onwarn(warning, warn) {
            if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
            warn(warning);
          },
          onLog(level, log, handler) {
            if (log.code === "MODULE_LEVEL_DIRECTIVE") return;
            handler(level, log);
          },
        },
      },
      // Web workers (the set-video analysis worker, lift-analysis/worker-client.ts)
      // are bundled as ES modules: they're created with { type: "module" } and
      // split their code, which Vite's default "iife" worker format can't do
      // (the production build failed on it).
      worker: {
        format: "es",
      },
      resolve: {
        alias: {
          // React Email pulls in htmlparser2 → entities. Force the hoisted v4.5.0
          // copy so nested v5+ copies (which removed ./lib/decode.js) don't break SSR.
          "entities/lib/decode.js": path.resolve(__dirname, "node_modules/entities/lib/decode.js"),
          "entities/lib/encode.js": path.resolve(__dirname, "node_modules/entities/lib/encode.js"),
          entities: path.resolve(__dirname, "node_modules/entities"),
        },
      },
      plugins: [
        // mediabunny (videos: the phone trims them, the server reads their length)
        // has a Node-only file reader we never use; leaving it out keeps the
        // server bundle off node:fs/promises.
        {
          name: "mediabunny-without-node-files",
          enforce: "pre",
          resolveId(source: string, importer?: string) {
            if (
              source === "./node.js" &&
              importer &&
              /[\\/]mediabunny[\\/]dist[\\/]modules[\\/]src[\\/]/.test(importer)
            )
              return "\0mediabunny-node-stub";
            return null;
          },
          load(id: string) {
            return id === "\0mediabunny-node-stub" ? "export const fs = {};" : null;
          },
        },
        VitePWA({
          // Manifest is hand-managed in public/manifest.json; only generate the SW here.
          registerType: "autoUpdate",
          injectRegister: null, // the guarded wrapper is the only registrar
          filename: "sw.js",
          strategies: "generateSW",
          manifest: false,
          devOptions: { enabled: false },
          workbox: {
            // No navigateFallback: the worker never answers a page load. Every
            // page (and its JS/CSS) comes from the server, so a worker left
            // over from an earlier publish can't hold the app on a white screen.
            // It has to be null: left out, the plugin falls back to "index.html",
            // which nothing precaches, so Workbox threw "non-precached-url" every
            // time the worker started and skipped the icon route below.
            navigateFallback: null,
            maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
            // Pull in our Web Push handlers (push, notificationclick,
            // pushsubscriptionchange) inside the same SW Workbox generates.
            // This keeps us at ONE service worker for offline + push.
            // (The version makes every installed worker update to this one.)
            importScripts: ["/push-sw.js?v=20261015-no-reload"],
            cleanupOutdatedCaches: true,
            // skipWaiting:true activates new SW versions immediately on next navigate
            // instead of waiting for all tabs to close. This prevents the "blank screen
            // after deploy" scenario where the old SW serves stale HTML that references
            // chunks that no longer exist on the CDN.
            skipWaiting: true,
            clientsClaim: true,
            // Precache only the app shell: index.html, manifest, and the icon set
            // shipped from /public. JS/CSS chunks and other assets are cached
            // lazily on first use by the runtimeCaching rules below. This keeps
            // the SW install fast (was ~395 files; now <10) and prevents stale
            // chunks from pinning users to old builds.
            // App-shell icons live in /public; point Workbox there so the glob
            // match doesn't depend on build-output copy order.
            globDirectory: path.resolve(__dirname, "public"),
            globPatterns: [
              "manifest.json",
              "favicon.ico",
              "favicon-32.png",
              "favicon-jf-red.*",
              "safari-pinned-tab.svg",
              "apple-touch-icon.png",
              "icon-192.png",
              "icon-512.png",
              "icon-1024.png",
              "icon-maskable-192.png",
              "icon-maskable-512.png",
            ],
            // Do not runtime-cache the app shell or JS/CSS. The server is the
            // source of truth for every launch, so installed iOS PWAs cannot remain
            // pinned to an older deployment. Static images may still be browser-cached.
            runtimeCaching: [
              // Minimal no-op-safe rule so Workbox always has a valid config;
              // only same-origin app icons, never JS/CSS/HTML.
              {
                urlPattern: ({ url }) =>
                  /\/(icon-[^/]*|apple-touch-icon|favicon[^/]*)\.(png|ico)$/.test(url.pathname),
                handler: "StaleWhileRevalidate",
                options: { cacheName: "jf-app-icons" },
              },
            ],
          },
        }),
      ],
    },
  }),
);
