import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const sourceDirs = ["src", "public"];
const configFiles = ["bun.lock", "package.json", "tsconfig.json", "vite.config.ts", "scripts/release/source-fingerprint.mjs"];

export function isReleaseSource(path) {
  return configFiles.includes(path) ||
    (sourceDirs.some((dir) => path.startsWith(dir + "/")) && path !== "src/routeTree.gen.ts");
}

export function fingerprintSourceBlobs(blobs) {
  const hash = createHash("sha256");
  for (const [path, blob] of [...blobs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    hash.update(`${path}\0${blob}\0`);
  }
  return hash.digest("hex");
}

function sourceFiles(root, directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(root, path);
    if (entry.isFile() && isReleaseSource(path)) return [path];
    return [];
  });
}

/** Hash the actual sources available to the builder, even on a Git-free Cloud build. */
export function fingerprintWorkingSource(root) {
  const paths = [
    ...configFiles.filter((path) => existsSync(join(root, path))),
    ...sourceDirs.flatMap((dir) => sourceFiles(root, dir)),
  ];
  return fingerprintSourceBlobs(paths.map((path) => {
    const bytes = readFileSync(join(root, path));
    // Match Git's blob object format so release planning can use the exact tree.
    const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    return [path, blob];
  }));
}
