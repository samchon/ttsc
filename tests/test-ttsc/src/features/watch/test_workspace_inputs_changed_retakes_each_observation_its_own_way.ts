import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { joinWorkspaceInput } from "../../../../../packages/ttsc/src/compiler/internal/build/joinWorkspaceInput";
import { observeWorkspaceInput } from "../../../../../packages/ttsc/src/compiler/internal/build/observeWorkspaceInput";
import { workspaceInputsChanged } from "../../../../../packages/ttsc/src/compiler/internal/build/workspaceInputsChanged";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the stale-input check re-observes workspace paths using the check
 * host's observation kind.
 *
 * The watch publishes the paths a check consulted only after the check, so an
 * edit in between is visible only by comparing the current filesystem with what
 * the check recorded (samchon/ttsc#1994).
 *
 * 1. Record a manifest digest, a file, a directory and a missing path.
 * 2. Require no change while each still matches.
 * 3. Change each one alone and require a change.
 * 4. Cross a regular file: a path below it stays missing, and a listing whose
 *    directory became a file answers `file` (samchon/ttsc#3600). A folder that
 *    is asked for its digest answers `directory`, which it still answers later
 *    (samchon/ttsc#3903).
 * 5. Join the observations of two readers in both orders: the side that tells more
 *    stays, and two that disagree never match again (samchon/ttsc#2506).
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production predicate against real files and compares its verdict after each authored transition.
 * @evidence contracts/testing.md#independent-expectations The digest comes from node:crypto over the authored bytes and the kinds from what the test created, not from the predicate.
 * @evidence contracts/testing.md#distinguishing-cases Same-size content changes, file-kind changes, a new file, a recovered path, and a directory link pointing to a different target each invalidate. Unchanged inputs do not, and neither does a path that a regular file blocks.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export over a TestProject allocation; no watcher or host starts.
 */
export function test_workspace_inputs_changed_retakes_each_observation_its_own_way(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-inputs-"),
  );
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const config = path.join(root, "tsconfig.json");
  const packages = path.join(root, "packages");
  const modules = path.join(root, "node_modules", ".modules.yaml");
  fs.writeFileSync(manifest, 'packages: ["a/*"]\n');
  fs.writeFileSync(config, "{}");
  fs.mkdirSync(packages);
  const digest = (text: string) =>
    "sha256:" + crypto.createHash("sha256").update(text).digest("hex");
  const recorded = {
    [manifest]: digest('packages: ["a/*"]\n'),
    [config]: "file",
    [packages]: "directory",
    [modules]: "missing",
  };
  assert.equal(workspaceInputsChanged(recorded), false);
  assert.equal(workspaceInputsChanged({}), false);

  fs.writeFileSync(manifest, 'packages: ["b/*"]\n');
  assert.equal(
    workspaceInputsChanged({ [manifest]: recorded[manifest]! }),
    true,
    "same-size different bytes must change the digest",
  );
  assert.equal(
    workspaceInputsChanged({ [manifest]: digest('packages: ["b/*"]\n') }),
    false,
  );

  fs.rmSync(config);
  fs.mkdirSync(config);
  assert.equal(
    workspaceInputsChanged({ [config]: "file" }),
    true,
    "a file replaced by a directory must change its kind",
  );
  assert.equal(workspaceInputsChanged({ [config]: "directory" }), false);

  fs.mkdirSync(path.dirname(modules));
  fs.writeFileSync(modules, "layoutVersion: 5\n");
  assert.equal(
    workspaceInputsChanged({ [modules]: "missing" }),
    true,
    "a created path must no longer read as missing",
  );
  assert.equal(
    workspaceInputsChanged({ [packages]: "unavailable" }),
    true,
    "a path the host could not observe is now a directory",
  );
  assert.equal(
    workspaceInputsChanged({
      [packages]: "directory",
      [path.join(root, "absent")]: "missing",
    }),
    false,
  );

  const blocked = path.join(root, "blocked");
  const below = path.join(blocked, "package.json");
  fs.writeFileSync(blocked, "a file where a directory could stand");
  assert.equal(
    workspaceInputsChanged({ [below]: "missing" }),
    false,
    "a path below a regular file was not missing",
  );
  for (const [file, expected] of [
    [blocked, "file"],
    [below, "missing"],
    [path.join(root, "absent"), "missing"],
  ] as const)
    assert.equal(
      observeWorkspaceInput(file, "entries:0"),
      expected,
      `the listing of ${path.basename(file)}`,
    );
  // A plugin load can name a folder, or a link to one, beside its files.
  const folder = observeWorkspaceInput(packages, "sha256:");
  assert.equal(folder, "directory", "the digest of a folder");
  assert.equal(
    workspaceInputsChanged({ [packages]: folder }),
    false,
    "a folder that stands as it was observed moved",
  );
  fs.rmSync(blocked);
  fs.mkdirSync(blocked);
  fs.writeFileSync(below, "{}");
  assert.equal(
    workspaceInputsChanged({ [below]: "missing" }),
    true,
    "a path that nothing blocks any more must be found",
  );

  // What two readers of one build saw is joined in either order.
  const text = digest('packages: ["b/*"]\n');
  const listing = "entries:0";
  const link = "realpath:" + root;
  for (const [left, right, expected] of [
    [text, text, text],
    [text, "file", text],
    [text, link, text],
    [listing, "directory", listing],
    [listing, link, listing],
    [link, "directory", link],
    [link, "file", link],
    [text, digest("{}"), "moved"],
    [text, "missing", "moved"],
    [text, "directory", "moved"],
    [listing, "entries:1", "moved"],
    [listing, "missing", "moved"],
    [link, "realpath:" + packages, "moved"],
    ["file", "missing", "moved"],
    ["moved", text, "moved"],
    ["moved", link, "moved"],
  ] as const)
    for (const order of [
      [left, right],
      [right, left],
    ]) {
      const joined: Record<string, string> = {};
      for (const observed of order)
        joinWorkspaceInput(joined, manifest, observed);
      assert.deepEqual(joined, { [manifest]: expected }, order.join(" + "));
    }
  // A reader that cannot tell what it saw leaves nothing to compare.
  for (const order of [[undefined], [text, undefined], [undefined, text]]) {
    const joined: Record<string, string> = {};
    for (const observed of order)
      joinWorkspaceInput(joined, manifest, observed);
    assert.deepEqual(joined, { [manifest]: "moved" }, order.join(" + "));
  }
  assert.equal(
    workspaceInputsChanged({ [manifest]: "moved" }),
    true,
    "a contradiction never matches, whatever the file holds now",
  );

  const alias = path.join(root, "linked-member");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(packages, alias, linkType);
  try {
    const observation = {
      [alias]: "realpath:" + fs.realpathSync.native(packages),
    };
    assert.equal(workspaceInputsChanged(observation), false);
    fs.unlinkSync(alias);
    fs.symlinkSync(config, alias, linkType);
    assert.equal(workspaceInputsChanged(observation), true);
  } finally {
    if (fs.existsSync(alias)) fs.unlinkSync(alias);
  }
}
