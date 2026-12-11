import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fingerprintSourceBlobs, isReleaseSource } from "./source-fingerprint.mjs";

const journalPath = "drizzle/migrations/meta/_journal.json";
const journalTag = /^[0-9]{4}_[0-9a-z_]+$/;
const gitSha = /^[a-f0-9]{40}$/;
const fileHash = /^[a-f0-9]{64}$/;

function git(...args) {
  return execFileSync("git", args, { maxBuffer: 32 * 1024 * 1024 });
}

function show(commit, path) {
  return git("show", `${commit}:${path}`);
}

function revision(sha) {
  if (!gitSha.test(sha ?? "")) throw new Error("Supply a full Git commit SHA for --commit and --since.");
  if (git("rev-parse", "--verify", `${sha}^{commit}`).toString().trim() !== sha)
    throw new Error(`Expected a commit: ${sha}`);
  return sha;
}

function journalEntries(commit, files) {
  const { dialect, entries } = JSON.parse(show(commit, journalPath));
  if (dialect !== "postgresql" || !Array.isArray(entries) || !entries.length) {
    throw new Error("The candidate has no PostgreSQL Drizzle migration journal.");
  }
  const tags = new Set();
  return entries.map((entry, index) => {
    const path = `drizzle/migrations/${entry.tag}.sql`;
    if (entry.idx !== index || !journalTag.test(entry.tag) || tags.has(entry.tag) ||
        !Number.isSafeInteger(entry.when) || entry.when <= (entries[index - 1]?.when ?? 0) || !files.has(path)) {
      throw new Error(`Invalid or missing Drizzle journal entry at index ${index}.`);
    }
    tags.add(entry.tag);
    return { tag: entry.tag, when: entry.when, path, sha256: sha256(show(commit, path)) };
  });
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readLedger(path) {
  if (!path) return null;
  const { rows } = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(rows) || !rows.length) throw new Error("Supply the complete nonempty live Drizzle ledger export.");
  const timestamps = new Set();
  return rows.map(({ created_at, hash }) => {
    const when = Number(created_at);
    if (!Number.isSafeInteger(when) || when < 1 || !fileHash.test(hash ?? "") || timestamps.has(when))
      throw new Error("The live ledger has an invalid or duplicate record.");
    timestamps.add(when);
    return { when, sha256: hash };
  });
}

function main() {
  const { values } = parseArgs({ options: {
    commit: { type: "string" }, since: { type: "string" },
    ledger: { type: "string" }, "expect-pending": { type: "string", multiple: true },
    "expect-recorded-source": { type: "string", multiple: true },
  } });
  const commit = revision(values.commit);
  const since = revision(values.since);
  git("merge-base", "--is-ancestor", since, commit);
  const tree = git("ls-tree", "-r", "-z", commit).toString().split("\0").filter(Boolean).map((line) => {
    const separator = line.indexOf("\t");
    const [mode, type, object] = line.slice(0, separator).split(" ");
    return { path: line.slice(separator + 1), mode, type, object };
  });
  const source = tree.filter(({ path }) => isReleaseSource(path));
  if (source.some(({ type, mode }) => type !== "blob" || mode === "120000"))
    throw new Error("The release fingerprint requires regular source files.");
  const sourceFingerprint = fingerprintSourceBlobs(source.map(({ path, object }) => [path, object]));
  const files = new Set(tree.map(({ path }) => path));
  const journal = journalEntries(commit, files);
  const ledger = readLedger(values.ledger);
  const latest = ledger && Math.max(...ledger.map(({ when }) => when));
  const appliedByTime = new Map(ledger?.map((entry) => [entry.when, entry.sha256]));
  const appliedHashes = new Set(appliedByTime.values());
  const unappliedJournal = ledger
    ? journal.filter(({ when }) => when > latest)
    : [];
  const problems = ledger ? [
    ...journal.filter(({ when, sha256 }) => appliedByTime.has(when) && appliedByTime.get(when) !== sha256)
      .map(({ path }) => `Live history has a different hash at the timestamp for ${path}.`),
    ...unappliedJournal.filter(({ sha256 }) => appliedHashes.has(sha256))
      .map(({ path }) => `A pending journal entry repeats SQL already present in live history: ${path}.`),
  ] : [];
  if (ledger && latest > journal.at(-1).when) {
    problems.push("The live ledger is ahead of this candidate. Wait for the managed migration files and journal to sync.");
  }
  const pendingHashes = new Set();
  for (const entry of unappliedJournal) {
    if (pendingHashes.has(entry.sha256)) problems.push(`Pending migrations repeat identical SQL at ${entry.path}.`);
    pendingHashes.add(entry.sha256);
  }
  const expected = values["expect-pending"] ?? [];
  if (ledger && JSON.stringify(expected) !== JSON.stringify(unappliedJournal.map(({ tag }) => tag)))
    problems.push("The pending Drizzle queue differs from the approved ordered list.");
  if (!ledger && expected.length) problems.push("An expected migration queue requires the live ledger export.");
  const recordedSources = (values["expect-recorded-source"] ?? []).map((path) => {
    if (!/^supabase\/migrations\/[0-9]{14}_[0-9a-z_-]+\.sql$/i.test(path) || !files.has(path))
      throw new Error(`Expected a checked-in Supabase migration file: ${path}.`);
    const hash = sha256(show(commit, path));
    const match = journal.find(({ when, sha256 }) => sha256 === hash && appliedByTime.get(when) === hash);
    if (!match) problems.push(`The live Drizzle ledger does not confirm the exact reviewed file: ${path}.`);
    return { path, sha256: hash, recordedAs: match?.tag ?? null };
  });

  const changed = git("diff", "--name-only", "--no-renames", "-z", since, commit, "--",
    "supabase/migrations", "supabase/functions", "src/routes/api")
    .toString().split("\0").filter(Boolean);
  const legacyChanges = changed.filter((path) => path.startsWith("supabase/migrations/")).map((path) => {
    if (!files.has(path)) return { path, state: "removed" };
    const hash = sha256(show(commit, path));
    const mirror = journal.find((entry) => entry.sha256 === hash);
    return { path, sha256: hash, journal: mirror?.tag ?? null,
      state: mirror && appliedByTime.get(mirror.when) === hash ? "recorded" : "review live catalog" };
  });
  const legacyByVersion = new Map();
  for (const path of files) {
    const version = /^supabase\/migrations\/([0-9]{14})_.+\.sql$/.exec(path)?.[1];
    if (version) legacyByVersion.set(version, [...(legacyByVersion.get(version) ?? []), path]);
  }
  const changedFiles = new Set(changed);
  const duplicateChangedLegacyVersions = [...legacyByVersion.entries()]
    .filter(([, paths]) => paths.length > 1 && paths.some((path) => changedFiles.has(path)))
    .map(([version, paths]) => ({ version, paths }));
  const applicablePaths = new Set(journal.map(({ path }) => path));
  const unmatchedRecords = ledger?.filter(({ when, sha256 }) =>
    !journal.some((entry) => entry.when === when && entry.sha256 === sha256)) ?? [];
  const skippedJournal = ledger ? journal.filter(({ when }) => when <= latest && !appliedByTime.has(when)) : [];
  for (const entry of skippedJournal) problems.push(`The runner would skip the unrecorded older journal entry ${entry.path}.`);
  const report = {
    commit, since, sourceFingerprint,
    liveLedgerChecked: !!ledger,
    latestRecordedTimestamp: latest,
    recordedJournalCount: ledger ? journal.filter(({ when, sha256 }) => appliedByTime.get(when) === sha256).length : null,
    unappliedJournal: ledger ? unappliedJournal : null,
    skippedJournal, unmatchedRecords,
    unjournaledDrizzleFiles: [...files].filter((path) => /^drizzle\/migrations\/[^/]+\.sql$/.test(path) && !applicablePaths.has(path)),
    legacyChanges,
    recordedSources,
    duplicateChangedLegacyVersions,
    edgeFunctionChanges: changed.filter((path) => path.startsWith("supabase/functions/")),
    serverRouteChanges: changed.filter((path) => path.startsWith("src/routes/api/")),
    problems,
  };
  console.log(JSON.stringify(report, null, 2));
  if (problems.length) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
