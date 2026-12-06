// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { fingerprintWorkingSource } from "./scripts/release/source-fingerprint.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load all env vars (no prefix) into process.env so server routes can read
// non-VITE_ secrets like SUPABASE_SERVICE_ROLE_KEY and LOVABLE_API_KEY during dev/build.
// VITE_-prefixed vars are still injected separately by the base config.
const serverEnv = loadEnv(process.env.NODE_ENV ?? "development", process.cwd(), "");
Object.assign(process.env, serverEnv);

// One id per build, compiled into both the client and the server bundle. A
// running app compares its own id with the server's to notice a new publish
// (see src/lib/app-freshness.ts).
const APP_BUILD_ID = process.env.APP_BUILD_ID || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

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

export default defineConfig({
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
          if (source === "./node.js" && importer && /[\\/]mediabunny[\\/]dist[\\/]modules[\\/]src[\\/]/.test(importer)) return "\0mediabunny-node-stub";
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
          // page (and its JS/CSS) comes from Lovable hosting, so a worker left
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
          // Do not runtime-cache the app shell or JS/CSS. Lovable hosting is the
          // source of truth for every launch, so installed iOS PWAs cannot remain
          // pinned to an older deployment. Static images may still be browser-cached.
          runtimeCaching: [
            // Minimal no-op-safe rule so Workbox always has a valid config;
            // only same-origin app icons, never JS/CSS/HTML.
            {
              urlPattern: ({ url }) => /\/(icon-[^/]*|apple-touch-icon|favicon[^/]*)\.(png|ico)$/.test(url.pathname),
              handler: "StaleWhileRevalidate",
              options: { cacheName: "jf-app-icons" },
            },
          ],
        },
      }),
    ],
  },
});
