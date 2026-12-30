import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  NEXT_VERSION_PATTERN,
  assertWorkspaceVersions,
  resolvePnpmCommand,
} from "./release-version.cjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = process.argv[2];
if (process.argv.length !== 3 || !NEXT_VERSION_PATTERN.test(version))
  throw new Error("Usage: pnpm release:next <major.minor.patch-next.number>");

const run = (command, args) => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed (${result.status})`);
  return result.stdout.trim();
};

if (
  run("git", ["--no-optional-locks", "branch", "--show-current"]) !== "master"
)
  throw new Error("Next releases must start from master.");
if (run("git", ["--no-optional-locks", "status", "--porcelain"]))
  throw new Error("Next releases require a clean worktree.");

run("git", ["fetch", "origin", "master", "--tags"]);
if (
  run("git", ["--no-optional-locks", "rev-parse", "HEAD"]) !==
  run("git", ["--no-optional-locks", "rev-parse", "origin/master"])
)
  throw new Error(
    "Master must match origin/master before preparing a next release.",
  );

const tag = `v${version}`;
const existingTag = spawnSync(
  "git",
  ["--no-optional-locks", "rev-parse", "-q", "--verify", `refs/tags/${tag}`],
  {
    stdio: "ignore",
    windowsHide: true,
  },
);
if (existingTag.error) throw existingTag.error;
if (existingTag.status === 0)
  throw new Error(`Release tag ${tag} already exists.`);
if (existingTag.status !== 1)
  throw new Error("Could not check the release tag.");

const { command: pnpmCommand, prefixArgs: pnpmPrefixArgs } = resolvePnpmCommand(
  process.env,
  process.execPath,
  "Run this script through pnpm release:next.",
);
run(pnpmCommand, [
  ...pnpmPrefixArgs,
  "exec",
  "bumpp",
  version,
  "--recursive",
  "--yes",
  "--no-push",
  "--commit",
  "chore(release): prepare v%s",
  "--tag",
  "v%s",
]);

assertWorkspaceVersions(root, version);
if (
  run("git", ["--no-optional-locks", "rev-parse", `${tag}^{commit}`]) !==
  run("git", ["--no-optional-locks", "rev-parse", "HEAD"])
)
  throw new Error(`${tag} does not point to the prepared release commit.`);
if (run("git", ["--no-optional-locks", "status", "--porcelain"]))
  throw new Error("The version tool left uncommitted files.");

// Publish only this commit and its tag; bumpp's default push sends all local tags.
run("git", [
  "push",
  "--atomic",
  "origin",
  "HEAD:refs/heads/master",
  `refs/tags/${tag}:refs/tags/${tag}`,
]);
console.log(
  `Prepared ${tag}; release.yml will publish it with the next npm tag.`,
);
