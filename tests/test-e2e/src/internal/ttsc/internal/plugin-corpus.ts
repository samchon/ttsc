/**
 * Shared helpers for plugin-corpus feature tests. Provides project scaffolding
 * (Go plugin source, package fixtures, lint project setup) and re-exports of
 * the ttsc CLI paths and workspace constants used across the plugin-corpus
 * feature suite.
 */
import {
  TestProject,
  getNativeLintProducer,
  linkNativeLintPackage,
} from "@ttsc/testing";
import assert from "node:assert/strict";
import nodeChildProcessForTrace from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { E2eProcessTrace } from "../../../../../utils/src/E2eProcessTrace";
import { ProjectFixtures } from "./ProjectFixtures";

const child_process = { ...nodeChildProcessForTrace, ...E2eProcessTrace };

/** Absolute identity of an immutable native producer shared by CLI consumers. */
function nativePluginSource(
  fixture:
    | "transformer"
    | "simple-source"
    | "runtime-source"
    | "raw-linked-host"
    | "own-linked-host" = "transformer",
): string {
  if (fixture === "raw-linked-host" || fixture === "own-linked-host") {
    return path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "go-linked-driver-host",
      "cmd",
      fixture === "raw-linked-host" ? "driver-host" : "emit-host",
    );
  }
  if (fixture === "runtime-source") {
    return path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "go-source-runtime-plugin",
    );
  }
  if (fixture === "transformer") {
    return path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "go-transformer",
      "cmd",
      "ttsc-go-transformer",
    );
  }
  return path.join(
    TestProject.WORKSPACE_ROOT,
    "packages",
    "ttsc",
    "test",
    "go-source-plugin",
    "go-plugin",
  );
}

function copyDirectory(from: string, to: string): void {
  fs.cpSync(from, to, { recursive: true });
}

/**
 * List the content-keyed plugin-binary directories under a plugin cache root,
 * excluding the lock-coordination directories `buildSourcePlugin` leaves beside
 * them.
 *
 * A source-plugin build creates the PERSISTENT `<key>.lock.v2` coordination
 * directory (and can leave `<key>.lock` / `<key>.lock.retired-*` tombstones) as
 * SIBLINGS of the `<key>` binary directory. ttsc's own cache GC
 * (`prunePluginCacheRoot.ts::collectPluginCacheEntries`) skips exactly these
 * when it enumerates cache entries, so a test that counts cache entries must do
 * the same. Otherwise the persistent v2 lock directory is miscounted as a
 * second content-keyed binary and a one-plugin build looks like two.
 */
function pluginCacheEntryDirs(pluginCacheRoot: string): string[] {
  return fs
    .readdirSync(pluginCacheRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isPluginCacheEntryDir(entry.name))
    .map((entry) => entry.name);
}

/**
 * Report whether a directory name under the plugin cache root is a
 * content-keyed binary entry rather than a lock-coordination sibling. Mirrors
 * the `.lock`-family exclusion in
 * `prunePluginCacheRoot.ts::collectPluginCacheEntries`; the `scratch-` guard is
 * a legacy carry-over from when build scratch dirs lived under the cache root.
 */
function isPluginCacheEntryDir(name: string): boolean {
  return (
    !name.startsWith("scratch-") &&
    !name.endsWith(".lock") &&
    !name.includes(".lock.")
  );
}

// setupLintProject copies a project fixture out to a tempdir and seeds a
// `node_modules/@ttsc/lint` symlink pointing at the workspace package, so
// `require("@ttsc/lint")` resolves the same way it would for a published
// install. Using a real symlink (instead of writing a relay file) keeps the
// plugin's `__dirname` pointed at its actual workspace or captured package root.
function setupLintProject(
  name: string,
  options: { nativeProducer?: "workspace" | "snapshot" } = {},
): string {
  const root = ProjectFixtures.copy(name);
  const linkDir = path.join(root, "node_modules", "@ttsc");
  fs.mkdirSync(linkDir, { recursive: true });
  const target =
    options.nativeProducer === "snapshot"
      ? getNativeLintProducer().packageRoot
      : path.join(TestProject.WORKSPACE_ROOT, "packages", "lint");
  const link = path.join(linkDir, "lint");
  linkNativeLintPackage(target, link);
  return root;
}

function goPath(): string | undefined {
  const localGo = path.join(os.homedir(), "go-sdk", "go", "bin");
  return fs.existsSync(localGo)
    ? `${localGo}${path.delimiter}${process.env.PATH ?? ""}`
    : process.env.PATH;
}

function commonJsProject(files: Record<string, string>, options?: any) {
  return TestProject.commonJsProject(files, options);
}

function copyProject(name: string) {
  return ProjectFixtures.copy(name);
}

function spawn(command: string, args: string[], options?: any) {
  return TestProject.spawn(command, args, options);
}

const NATIVE_BINARY = TestProject.NATIVE_BINARY;
const REQUIRE_FROM_TEST = TestProject.REQUIRE_FROM_TEST;
const TSGO_BINARY = TestProject.TSGO_BINARY;
const TTSC_BIN = TestProject.TTSC_BIN;
const TTSX_BIN = TestProject.TTSX_BIN;
const WORKSPACE_ROOT = TestProject.WORKSPACE_ROOT;

export {
  assert,
  commonJsProject,
  copyDirectory,
  copyProject,
  fs,
  goPath,
  nativePluginSource,
  os,
  path,
  pluginCacheEntryDirs,
  setupLintProject,
  spawn,
  TSGO_BINARY as tsgoBinary,
  TTSC_BIN as ttscBin,
  TTSX_BIN as ttsxBin,
  WORKSPACE_ROOT as workspaceRoot,
};
