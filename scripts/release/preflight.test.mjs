import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprintWorkingSource } from "./source-fingerprint.mjs";

const preflight = fileURLToPath(new URL("./preflight.mjs", import.meta.url));
const digest = (sql) => createHash("sha256").update(sql).digest("hex");

test("inventory ties app sources and the pending queue to the reviewed Git tree", () => {
  const root = mkdtempSync(join(tmpdir(), "jf-release-test-"));
  try {
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
    const write = (file, content) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    };
    git("init");
    git("config", "user.name", "Release fixture");
    git("config", "user.email", "release-fixture@example.test");
    const journal = (...entries) => write("drizzle/migrations/meta/_journal.json", JSON.stringify({ dialect: "postgresql", entries }));
    const oldSql = "select 1;\n";
    const nextSql = "select 2;\n";
    const old = { idx: 0, tag: "0000_baseline", when: 100 };
    const next = { idx: 1, tag: "0001_new_check", when: 200 };
    write("src/index.ts", "export const version = 1;\n");
    write("public/static.txt", "hello\n");
    write("drizzle/migrations/0000_baseline.sql", oldSql);
    journal(old);
    git("add", ".");
    git("commit", "-m", "Base");
    const since = git("rev-parse", "HEAD");

    write("src/index.ts", "export const version = 2;\n");
    write("drizzle/migrations/0001_new_check.sql", nextSql);
    write("supabase/migrations/20260101000000_baseline.sql", oldSql);
    write("supabase/functions/fixture/index.ts", "export const edge = true;\n");
    journal(old, next);
    git("add", ".");
    git("commit", "-m", "Candidate");
    const commit = git("rev-parse", "HEAD");
    const ledger = join(root, "live.json");
    const run = (...args) => spawnSync(process.execPath, [preflight, "--commit", commit, "--since", since, ...args], { cwd: root, encoding: "utf8" });
    const applied = { created_at: "100", hash: digest(oldSql) };
    write("live.json", JSON.stringify({ rows: [applied] }));
    write(".env", "IGNORED=value");
    write("src/routeTree.gen.ts", "generated");
    const ready = run("--ledger", ledger, "--expect-pending", next.tag);
    assert.equal(ready.status, 0, ready.stderr);
    const report = JSON.parse(ready.stdout);
    assert.equal(report.sourceFingerprint, fingerprintWorkingSource(root));
    assert.deepEqual(report.unappliedJournal.map((entry) => entry.tag), [next.tag]);
    assert.equal(report.legacyChanges[0].state, "recorded");
    const baselineSource = "supabase/migrations/20260101000000_baseline.sql";
    const recorded = run("--ledger", ledger, "--expect-pending", next.tag, "--expect-recorded-source", baselineSource);
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.equal(JSON.parse(recorded.stdout).recordedSources[0].recordedAs, old.tag);
    assert.deepEqual(report.edgeFunctionChanges, ["supabase/functions/fixture/index.ts"]);
    assert.equal(run("--ledger", ledger).status, 1, "an unexpected live queue must stop the review");
    assert.equal(JSON.parse(run().stdout).unappliedJournal, null, "offline inventory cannot claim a live queue");

    write("live.json", JSON.stringify({ rows: [{ created_at: "100", hash: digest(nextSql) }] }));
    const drift = run("--ledger", ledger, "--expect-pending", next.tag);
    assert.equal(drift.status, 1);
    const problems = JSON.parse(drift.stdout).problems.join("\n");
    assert.match(problems, /different hash/);
    assert.match(problems, /repeats SQL already present/);
    const sourceDrift = run("--ledger", ledger, "--expect-pending", next.tag, "--expect-recorded-source", baselineSource);
    assert.equal(sourceDrift.status, 1);
    assert.match(JSON.parse(sourceDrift.stdout).problems.join("\n"), /does not confirm the exact reviewed file/);

    write("live.json", JSON.stringify({ rows: [
      { created_at: "100", hash: digest(oldSql) },
      { created_at: "200", hash: digest(nextSql) },
      { created_at: "300", hash: digest("select 3;") },
    ] }));
    const ahead = run("--ledger", ledger);
    assert.equal(ahead.status, 1);
    assert.match(JSON.parse(ahead.stdout).problems.join("\n"), /live ledger is ahead/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
