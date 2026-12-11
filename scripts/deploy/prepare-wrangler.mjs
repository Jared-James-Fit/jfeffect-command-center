#!/usr/bin/env node
// Turns the wrangler.json Nitro writes into the one we deploy to Cloudflare.
//
//   node scripts/deploy/prepare-wrangler.mjs staging|production [--attach-routes]
//
// - Applies deploy/cloudflare/worker-settings.json (common + the environment).
// - Fills "from-.env" vars from the committed .env (public values only).
// - Copies the service worker VitePWA writes to dist/ (sw.js, workbox-*.js)
//   into the static assets, as Lovable's publish step does; without it
//   installed apps lose /sw.js and with it push notifications.
// - Copies deploy/cloudflare/_headers into the static assets.
// - Adds zone routes jfeffect.com/* and www.jfeffect.com/* only with
//   --attach-routes. A route does nothing while its DNS record is DNS-only;
//   the cutover is turning the proxy on for the existing A record, and the
//   rollback is turning it off: no record is deleted, so resolvers never see
//   a gap to cache (docs/runbooks/deploy-and-rollback.md, step B).
// Secrets are never written here: they live in Cloudflare.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function parseDotenv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** The deployable config: Nitro's output with our settings on top. Pure. */
export function buildWranglerConfig(
  nitroConfig,
  settings,
  envName,
  dotenv,
  { attachRoutes = false, backend = null } = {},
) {
  if (!["staging", "production"].includes(envName))
    throw new Error(`unknown environment: ${envName}`);
  const common = settings.common ?? {};
  const env = settings[envName] ?? {};
  const { domains = [], vars: envVars = {}, ...envRest } = env;
  const { vars: commonVars = {}, ...commonRest } = common;
  const vars = {};
  for (const [k, v] of Object.entries({ ...commonVars, ...envVars })) {
    if (v === "from-.env") {
      const found = dotenv[k] ?? dotenv[`VITE_${k}`];
      if (!found) throw new Error(`${k} is "from-.env" but .env has neither ${k} nor VITE_${k}`);
      vars[k] = found;
    } else {
      vars[k] = v;
    }
  }
  // Backend move: a deploy can point this Worker at another Supabase project
  // (the URL and its public key only; the service key travels as a secret).
  if (backend) {
    if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(backend.url ?? ""))
      throw new Error(`backend url must be https://<ref>.supabase.co, got ${backend.url}`);
    if (!backend.publishableKey) throw new Error("backend publishable key missing");
    vars.SUPABASE_URL = backend.url;
    vars.SUPABASE_PUBLISHABLE_KEY = backend.publishableKey;
  }
  const config = {
    ...nitroConfig,
    ...commonRest,
    ...envRest,
    vars: { ...(nitroConfig.vars ?? {}), ...vars },
  };
  delete config.routes;
  if (attachRoutes) {
    if (envName !== "production") throw new Error("--attach-routes is for production only");
    if (!domains.length) throw new Error("no domains configured for production");
    config.routes = domains.map((host) => ({
      pattern: `${host}/*`,
      zone_name: host.split(".").slice(-2).join("."),
    }));
  }
  return config;
}

/** Copies dist/'s top-level files (the service worker) into the assets; never overwrites. */
export function copyServiceWorker(distDir, publicDir) {
  if (!fs.existsSync(distDir)) return [];
  const copied = [];
  for (const f of fs.readdirSync(distDir, { withFileTypes: true })) {
    if (!f.isFile()) continue;
    const to = path.join(publicDir, f.name);
    if (fs.existsSync(to)) continue;
    fs.copyFileSync(path.join(distDir, f.name), to);
    copied.push(f.name);
  }
  return copied;
}

function main() {
  const [envName, ...flags] = process.argv.slice(2);
  const attachRoutes = flags.includes("--attach-routes");
  const out = path.join(ROOT, ".output");
  const wranglerPath = path.join(out, "server", "wrangler.json");
  if (!fs.existsSync(wranglerPath))
    throw new Error(`${wranglerPath} missing: run npm run build first`);
  const copied = copyServiceWorker(path.join(ROOT, "dist"), path.join(out, "public"));
  if (!fs.existsSync(path.join(out, "public", "sw.js")))
    throw new Error("no sw.js in dist/ or .output/public: the build did not finish");
  const nitroConfig = JSON.parse(fs.readFileSync(wranglerPath, "utf8"));
  const settings = JSON.parse(
    fs.readFileSync(path.join(ROOT, "deploy/cloudflare/worker-settings.json"), "utf8"),
  );
  const dotenv = parseDotenv(fs.readFileSync(path.join(ROOT, ".env"), "utf8"));
  const backend = process.env.BACKEND_SUPABASE_URL
    ? {
        url: process.env.BACKEND_SUPABASE_URL,
        publishableKey: process.env.BACKEND_SUPABASE_PUBLISHABLE_KEY,
      }
    : null;
  const config = buildWranglerConfig(nitroConfig, settings, envName, dotenv, {
    attachRoutes,
    backend,
  });
  if (backend) console.log(`backend: ${backend.url}`);
  fs.writeFileSync(wranglerPath, JSON.stringify(config, null, 2) + "\n");
  fs.copyFileSync(
    path.join(ROOT, "deploy/cloudflare/_headers"),
    path.join(out, "public", "_headers"),
  );
  console.log(`copied from dist: ${copied.join(", ") || "nothing"}`);
  console.log(
    `prepared ${config.name} (${envName})${attachRoutes ? ` with routes ${config.routes.map((r) => r.pattern).join(", ")}` : ""}`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
