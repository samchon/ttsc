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

function discoverPackages(root, patterns) {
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
    const physical = realPath(directory);
    if (!hasInstalledAncestor(physical)) packages.push({ directory, physical });
  }
  return packages;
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
  discoverPackages,
  isInstalledDirectory,
  manifestNames,
  parsePatterns,
};

if (require.main === module) {
  // The native caller supplies the bytes it observed, so a second read cannot
  // pair a new member list with the old manifest's input witness.
  const root = process.argv[2];
  delete process.env.TINYGLOBBY_DEBUG;
  const patterns = parsePatterns(fs.readFileSync(0, "utf8"));
  process.stdout.write(
    JSON.stringify(
      patterns === null
        ? null
        : {
            manifestNames,
            packages: discoverPackages(root, patterns),
          },
    ),
  );
}
