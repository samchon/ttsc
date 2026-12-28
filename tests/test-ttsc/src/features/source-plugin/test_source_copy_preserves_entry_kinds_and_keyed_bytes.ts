import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { collectPluginSourceFiles } from "../../../../../packages/ttsc/src/plugin/internal/source/collectPluginSourceFiles";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies source copying preserves keyed files and distinguishes entry kinds.
 *
 * A worktree .git file and a directory ending in ~ enter the selected snapshot,
 * while directory-name and file-name exclusions stay absent. A single copied
 * tree must preserve exactly that authored distinction before any compiler
 * runs.
 *
 * 1. Author regular source files, a worktree file and a backup-shaped directory.
 *    Contrast pruned directories, backup files and two links, and refuse to key
 *    the one a build would read, naming its path.
 * 2. Copy the tree and compare literal paths and file bytes.
 * 3. Remove the refused link, then compare the collected files and the digest the
 *    copy returned with a reading of both trees.
 * 4. Copy the tree while two folders of it are sources of their own, one of them
 *    to another place. Only the one the copy covers gets a digest, the one its
 *    own copy would return.
 * 5. Give the copy a regular file as its source, which it refuses.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual SourcePluginWorkspace.materialize copies vendor/lib/dist/build source, the worktree .git file and notes~/notes.txt while leaving out repository/cache directories, backup/archive files and a directory link. The digest it returns equals the source's and the copy's.
 * @evidence contracts/testing.md#independent-expectations Authored literal relative paths and file contents define the expected copy independently of the filter and digest. Digest equality supplements these byte assertions and does not generate their expectations.
 * @evidence contracts/testing.md#distinguishing-cases The same .git spelling appears as an accepted file and a rejected nested directory; notes~ is an accepted directory while notes.txt~ is rejected as a file. Ordinary generated Go directories remain selected, named exclusions stay absent and a link cannot import unkeyed bytes; a contributing link is refused by both readers while one named node_modules is passed over; a source that names a file fails with ENOTDIR; the test checks ttsc snapshot policy, not Go dependency membership.
 * @evidence contracts/testing.md#execution-ownership The source unit calls actual copy and digest operations on one owned temporary filesystem. It starts no compiler, metadata child, installed consumer or native subscription.
 */
export function test_source_copy_preserves_entry_kinds_and_keyed_bytes(): void {
  const root = TestProject.tmpdir("ttsc-source-copy-");
  const source = path.join(root, "source");
  const copied = path.join(root, "copied");
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages",
      "ttsc",
      "test",
      "fixtures",
      "unit",
      "source_copy_preserves_entry_kinds_and_keyed_bytes",
      "inputs-1",
    ),
    root,
  );
  for (const relative of [
    "source/main.go",
    "source/vendor/local/value.go",
    "source/lib/helper.go",
    "source/dist/generated.go",
    "source/build/generated.go",
    "source/node_modules/dependency/value.go",
    "outside/unkeyed.go",
  ])
    fs.renameSync(
      path.join(root, `${relative}.txt`),
      path.join(root, relative),
    );
  const expected = [
    ["main.go", "package main\n"],
    ["vendor/local/value.go", "package local\n"],
    ["lib/helper.go", "package helper\n"],
    ["dist/generated.go", "package generated\n"],
    ["build/generated.go", "package generated\n"],
    [".git", "gitdir: ../.git/worktrees/plugin\n"],
    ["notes~/notes.txt", "kept notes\n"],
  ] as const;
  for (const [relative, bytes] of expected) {
    const location = path.join(source, relative);
    if (!relative.endsWith(".go")) {
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, bytes);
    }
    assert.equal(fs.readFileSync(location, "utf8"), bytes);
  }
  const omitted = [
    "nested/.git/objects",
    "node_modules/dependency/value.go",
    ".ttsc/cache",
    "notes.txt~",
    "archive.tgz",
    "go.work",
  ];
  for (const relative of omitted) {
    const location = path.join(source, relative);
    if (!relative.endsWith(".go")) {
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, "excluded\n");
    }
    assert.equal(fs.readFileSync(location, "utf8"), "excluded\n");
  }
  const outside = path.join(root, "outside");
  assert.equal(
    fs.readFileSync(path.join(outside, "unkeyed.go"), "utf8"),
    "package outside\n",
  );
  const link = path.join(source, "linked");
  for (const name of [link, path.join(source, "nested", "node_modules")])
    fs.symlinkSync(
      outside,
      name,
      process.platform === "win32" ? "junction" : "dir",
    );
  // A key would not cover what the link names, so it is refused by its path.
  for (const read of [collectPluginSourceFiles, pluginSourceDigest])
    assert.throws(
      () => read(source),
      (error) =>
        error instanceof Error &&
        error.message.includes(`contains a link at ${link}.`),
      read.name,
    );
  // A build writes into its copy and removes it, whatever the source allows.
  const locked = path.join("notes~", "notes.txt");
  fs.chmodSync(path.join(source, locked), 0o444);
  const digest = SourcePluginWorkspace.materialize(source, copied);
  fs.chmodSync(path.join(source, locked), 0o644);
  assert.notEqual(fs.statSync(path.join(copied, locked)).mode & 0o200, 0);
  // The copy leaves the link out. Without it the source is read, although the
  // link under an excluded name is still there.
  fs.rmSync(link, { recursive: false });
  assert.deepEqual(
    collectPluginSourceFiles(source),
    expected.map(([relative]) => path.join(source, relative)).sort(),
  );
  const entries = fs.readdirSync(copied, {
    recursive: true,
    withFileTypes: true,
  });
  assert.equal(
    entries.every((entry) => entry.isFile() || entry.isDirectory()),
    true,
  );
  assert.deepEqual(
    fs.readdirSync(path.join(copied, "nested")),
    [],
    "a pruned directory leaves its parent empty",
  );
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(copied, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    )
    .sort();
  assert.deepEqual(files, expected.map(([relative]) => relative).sort());
  for (const [relative, bytes] of expected)
    assert.equal(
      fs.readFileSync(path.join(copied, relative), "utf8"),
      bytes,
      relative,
    );
  assert.equal(digest, pluginSourceDigest(source));
  assert.equal(digest, pluginSourceDigest(copied));
  // One reading serves a source inside the source, if it lands in place.
  const nested = {
    copies: new Map([
      [path.join(source, "vendor"), path.join(root, "again", "vendor")],
      [path.join(source, "lib"), path.join(root, "elsewhere")],
    ]),
    digests: new Map<string, string>(),
  };
  assert.equal(
    SourcePluginWorkspace.materialize(source, path.join(root, "again"), nested),
    digest,
  );
  assert.deepEqual(
    [...nested.digests],
    [
      [
        path.join(source, "vendor"),
        SourcePluginWorkspace.materialize(
          path.join(source, "vendor"),
          path.join(root, "alone"),
        ),
      ],
    ],
  );
  // A source that names a file is refused by its kind, not copied as nothing.
  assert.throws(
    () =>
      SourcePluginWorkspace.materialize(
        path.join(source, "main.go"),
        path.join(root, "refused"),
      ),
    { code: "ENOTDIR" },
  );
}
