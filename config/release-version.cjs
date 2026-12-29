"use strict";

const fs = require("node:fs");
const path = require("node:path");

const STABLE_TAG_PATTERN = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const NEXT_TAG_PATTERN =
  /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-next\.(?:0|[1-9]\d*)$/;
const NEXT_VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-next\.(?:0|[1-9]\d*)$/;

const WORKSPACE_GROUPS = ["benchmarks", "packages", "tests"];

/**
 * Validate a release tag (and optional git ref) and return its npm dist-tag
 * channel and semver version without the leading `v`.
 *
 * @param {string | undefined} tag
 * @param {string | undefined} [ref]
 * @returns {{ channel: "latest" | "next"; version: string }}
 */
function classifyReleaseTag(tag, ref) {
  const channel =
    typeof tag === "string" && STABLE_TAG_PATTERN.test(tag)
      ? "latest"
      : typeof tag === "string" && NEXT_TAG_PATTERN.test(tag)
        ? "next"
        : null;
  if (!channel || (ref !== undefined && ref !== `refs/tags/${tag}`))
    throw new Error(`Unsupported release tag: ${tag}`);
  return { channel, version: tag.slice(1) };
}

/**
 * Collect every release-versioned workspace `package.json` relative to `root`.
 *
 * @param {string} root
 * @returns {string[]}
 */
function collectWorkspaceManifests(root) {
  const manifests = [
    "package.json",
    "config/package.json",
    "website/package.json",
  ];
  for (const group of WORKSPACE_GROUPS) {
    const groupDir = path.join(root, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const directory of fs.readdirSync(groupDir).sort()) {
      const relative = path.posix.join(group, directory, "package.json");
      if (fs.existsSync(path.join(root, relative))) manifests.push(relative);
    }
  }
  manifests.push("packages/lint/test/lint-contributor-demo/package.json");
  return manifests;
}

/**
 * Verify that every release-versioned workspace manifest matches `version`.
 *
 * @param {string} root
 * @param {string} version
 * @returns {string[]}
 */
function assertWorkspaceVersions(root, version) {
  const manifests = collectWorkspaceManifests(root);
  for (const file of manifests) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
    if (manifest.version !== version)
      throw new Error(`${file}: expected ${version}, got ${manifest.version}`);
  }
  return manifests;
}

/**
 * Resolve the executable and leading arguments to re-invoke pnpm from an
 * npm/pnpm lifecycle script (`npm_execpath`), supporting both JS entrypoints
 * (corepack/npm) and standalone native pnpm binaries.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [execPath]
 * @param {string} [hint]
 * @returns {{ command: string; prefixArgs: string[] }}
 */
function resolvePnpmCommand(
  env = process.env,
  execPath = process.execPath,
  hint = "Run this script through pnpm.",
) {
  const pnpm = env.npm_execpath;
  if (!pnpm) throw new Error(hint);
  const isScript = /\.[cm]?js$/i.test(pnpm);
  return {
    command: isScript ? execPath : pnpm,
    prefixArgs: isScript ? [pnpm] : [],
  };
}

module.exports = {
  NEXT_TAG_PATTERN,
  NEXT_VERSION_PATTERN,
  STABLE_TAG_PATTERN,
  assertWorkspaceVersions,
  classifyReleaseTag,
  collectWorkspaceManifests,
  resolvePnpmCommand,
};
