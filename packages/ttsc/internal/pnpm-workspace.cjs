"use strict";

const fs = require("node:fs");
const path = require("node:path");

const manifestNames = ["package.json", "package.json5", "package.yaml"];

function parsePatterns(content) {
  const { parse } = require("yaml");
  try {
    const value = parse(content)?.packages;
    if (value === undefined) return [];
    if (
      Array.isArray(value) &&
      value.every(
        (pattern) =>
          typeof pattern === "string" &&
          !path.isAbsolute(pattern.replace(/^!/, "")),
      )
    )
      return value;
  } catch {
    // A malformed workspace manifest establishes no package ownership.
  }
  return null;
}

function discoverPackages(root, patterns, candidates) {
  const { globSync } = require("tinyglobby");
  // Match pnpm 10.6's manifest patterns and directory traversal rules.
  // https://github.com/pnpm/pnpm/blob/v10.6.4/fs/find-packages/src/index.ts
  const manifests = patterns.flatMap((pattern) =>
    manifestNames.map((file) => pattern.replace(/\/?$/, `/${file}`)),
  );
  const directories = new Set(
    globSync(manifests, {
      cwd: root,
      expandDirectories: false,
      ignore: ["**/node_modules/**", "**/bower_components/**"],
    }).map((file) => path.dirname(path.resolve(root, file))),
  );
  const packages = [];
  for (const directory of directories) {
    const physical = candidates?.[directory]?.physical || realPath(directory);
    if (!hasInstalledAncestor(physical)) packages.push({ directory, physical });
  }
  return packages;
}

// Only literal directories and one-level wildcards have a bounded candidate
// set here. The glob engine still decides every inclusion and exclusion. Its
// answer is reusable only while these candidates have the same package roots.
function discoveryInputs(root, patterns) {
  const parents = new Set();
  const directories = new Set();
  for (const pattern of patterns) {
    // A leading !(...) is an extglob, not a negative pattern. It may add
    // candidates outside the positive literals and cannot be skipped.
    if (pattern.startsWith("!") && !pattern.startsWith("!(")) continue;
    const parts = pattern.split("/");
    const last = parts.at(-1);
    const wildcard =
      last === "*" || /^@\([\w@.-]+(?:\|[\w@.-]+)*\)$/.test(last);
    if (wildcard) parts.pop();
    if (parts.some((part) => !/^[\w@.-]+$/.test(part) || part === ".."))
      return null;
    (wildcard ? parents : directories).add(path.resolve(root, ...parts));
  }
  if (patterns.length && !parents.size && !directories.size) return null;
  const entries = Object.create(null);
  const candidates = Object.create(null);
  try {
    for (const parent of parents) {
      try {
        entries[parent] = packageDirectoryObservation(parent, directories);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        entries[parent] = "missing";
      }
    }
    for (const directory of directories) {
      const candidate = {};
      for (const name of manifestNames) {
        const stat = fs.statSync(path.join(directory, name), {
          throwIfNoEntry: false,
        });
        if (!stat) continue;
        if (!stat.isFile()) return null;
        candidate.manifest = name;
        candidate.physical = fs.realpathSync.native(directory);
        break;
      }
      candidates[directory] = candidate;
    }
    return { entries, candidates };
  } catch {
    // Inaccessible entries cannot justify reuse.
    return null;
  }
}

function packageDirectoryObservation(parent, directories) {
  // Native ReadDir sorts UTF-8 bytes. UTF-16 order differs for astral names.
  const names = [];
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    directories?.add(path.join(parent, entry.name));
    names.push(
      Buffer.from(entry.name + (entry.isSymbolicLink() ? "\0l" : "\0d")),
    );
  }
  const hash = require("node:crypto").createHash("sha256");
  hash.update(fs.realpathSync.native(parent)).update("\0");
  for (const name of names.sort(Buffer.compare)) hash.update(name);
  return "entries:" + hash.digest("hex");
}

function hasInstalledAncestor(directory) {
  for (let current = directory; ; current = path.dirname(current)) {
    if (isInstalledDirectory(current)) return true;
    if (path.dirname(current) === current) return false;
  }
}

function isInstalledDirectory(directory, observe = () => {}) {
  const basename = path.basename(directory);
  if (basename === "node_modules") return true;
  if (basename.toLowerCase() !== "node_modules") return false;
  const lowercase = path.join(path.dirname(directory), "node_modules");
  const inputs = [directory, lowercase];
  observe(inputs);
  try {
    return (
      fs.realpathSync.native(directory) === fs.realpathSync.native(lowercase)
    );
  } catch {
    return false;
  } finally {
    observe(inputs);
  }
}

function realPath(directory) {
  try {
    return (fs.realpathSync.native ?? fs.realpathSync)(directory);
  } catch {
    return directory;
  }
}

module.exports = {
  discoveryInputs,
  discoverPackages,
  hasInstalledAncestor,
  isInstalledDirectory,
  manifestNames,
  packageDirectoryObservation,
  parsePatterns,
};

if (require.main === module) {
  // The native caller supplies the bytes it observed, so a second read cannot
  // pair a new member list with the old manifest's input witness.
  const root = process.argv[2];
  delete process.env.TINYGLOBBY_DEBUG;
  const patterns = parsePatterns(fs.readFileSync(0, "utf8"));
  const inputs = patterns && discoveryInputs(root, patterns);
  process.stdout.write(
    JSON.stringify(
      patterns === null
        ? null
        : {
            manifestNames,
            // A pattern naming a parent directory can list a package outside
            // root, so the native caller then consults directories outside it.
            leavesRoot: patterns.some(
              (pattern) => !pattern.startsWith("!") && pattern.includes(".."),
            ),
            inputs,
            packages: discoverPackages(root, patterns, inputs?.candidates),
          },
    ),
  );
}
