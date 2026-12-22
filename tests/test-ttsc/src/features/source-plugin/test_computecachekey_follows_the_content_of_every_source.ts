import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { computeCacheKey } from "../../../../../packages/ttsc/src/plugin/internal/source/computeCacheKey";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies computeCacheKey follows the content of every source of one build.
 *
 * A key that misses one source serves a stale binary, and a key that takes in
 * how a source was named builds the same binary twice (#625).
 *
 * 1. Write a plugin, one overlay and two contributors, and take their key.
 * 2. Edit one file at a time, require another key, then restore the file and
 *    require the first key again.
 * 3. Name the same sources in other ways, and require the first key.
 * 4. Give a contributor another name, trade the sources of two, and ask for the
 *    ownership of packages, and require another key for each.
 * 5. Change one Go setting, the entry or a version at a time, and require another
 *    key. Move the scratch folders, and require the first key.
 *
 * @evidence contracts/testing.md#behavioral-verification Each edit of the Go source, of an embedded data file, of a nested package, of a package under vendor, lib, dist or build, of the overlay or of a contributor moves the key, and its restoration brings the first key back.
 * @evidence contracts/testing.md#independent-expectations Every edited file enters the build, so its binary may differ; a trailing separator, forward slashes, a dot segment or another order of the contributors names the same files. A loader that requires an executable may not take a binary built without that check. Go builds another artifact for another target, tag, toolchain or package, and ttsc replaces the caller's scratch folders before it runs Go. No expected digest comes from the product.
 * @evidence contracts/testing.md#distinguishing-cases One file changes per row while its length stays, and the restored bytes carry a new modification time, so a key of names, sizes or times fails. Renamed and traded contributors keep the same bytes. Each required kind and each setting changes alone, and one population comes in both orders.
 * @evidence contracts/testing.md#execution-ownership Direct calls of the key function on one temporary tree, with no Go command and no replaced module, so no process starts.
 */
export const test_computecachekey_follows_the_content_of_every_source = () => {
  const root = TestProject.tmpdir("ttsc-source-key-");
  const at = (relative: string): string =>
    path.join(root, ...relative.split("/"));
  const module = (name: string): string =>
    `module example.com/${name}\n\ngo 1.26\n`;
  const sources: Record<string, string> = {
    "plugin/main.go":
      'package main\n\nimport _ "embed"\n\n//go:embed rules.json\nvar rules string\n\nconst Value = 1\n',
    "plugin/rules.json": '{"Value":1}\n',
    "plugin/sub/helper.go": "package sub\n\nconst Value = 1\n",
    "plugin/vendor/helper.go": "package vendor\n\nconst Value = 1\n",
    "plugin/lib/helper.go": "package lib\n\nconst Value = 1\n",
    "plugin/dist/helper.go": "package dist\n\nconst Value = 1\n",
    "plugin/build/helper.go": "package build\n\nconst Value = 1\n",
    "overlay/host.go": "package overlay\n\nconst Value = 1\n",
    "left/value.go": "package left\n\nconst Value = 1\n",
    "right/value.go": "package right\n\nconst Value = 1\n",
  };
  for (const [relative, text] of Object.entries({
    ...sources,
    "plugin/go.mod": module("plugin"),
    "overlay/go.mod": module("overlay"),
    "left/go.mod": module("left"),
    "right/go.mod": module("right"),
  })) {
    fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
    fs.writeFileSync(at(relative), text);
  }

  const left = { name: "left", source: at("left") };
  const right = { name: "right", source: at("right") };
  const env = {
    GOARCH: "amd64",
    GOFLAGS: "-tags=alpha",
    GOOS: "linux",
    GOVERSION: "go1.26.0",
    TEMP: at("first-temp"),
  };
  const key = (
    change: Partial<Parameters<typeof computeCacheKey>[0]> = {},
  ): string =>
    computeCacheKey({
      contributors: [left, right],
      dir: at("plugin"),
      entry: ".",
      env,
      overlayDirs: [at("overlay")],
      ttscVersion: "1.0.0",
      tsgoVersion: "7.0.0-dev",
      ...change,
    });
  const original = key();
  assert.match(original, /^[0-9a-f]{32}$/);
  const failures = new TestFailureLedger();

  for (const [relative, text] of Object.entries(sources))
    failures.row(`edit of ${relative}`, () => {
      const edited = text.replace(/1\b(?=\}?\n$)/, "2");
      assert.notEqual(edited, text, "the row must edit its file");
      try {
        fs.writeFileSync(at(relative), edited);
        assert.notEqual(key(), original);
      } finally {
        fs.writeFileSync(at(relative), text);
      }
      assert.equal(key(), original, "restored");
    });

  const plugin = at("plugin");
  for (const [name, change] of [
    ["trailing separator", { dir: plugin + path.sep }],
    ["forward slashes", { dir: plugin.replaceAll(path.sep, "/") }],
    ["parent segment", { dir: `${plugin}${path.sep}sub${path.sep}..` }],
    ["dot segment", { dir: `${root}${path.sep}.${path.sep}plugin` }],
    ["contributors in reverse", { contributors: [right, left] }],
  ] satisfies [string, Parameters<typeof key>[0]][])
    failures.row(name, () => assert.equal(key(change), original));

  for (const [name, contributors] of [
    ["renamed contributor", [left, { ...right, name: "third" }]],
    [
      "traded sources",
      [
        { ...left, source: right.source },
        { ...right, source: left.source },
      ],
    ],
    ["missing contributor", [left]],
  ] satisfies [string, (typeof left)[]][])
    failures.row(name, () => assert.notEqual(key({ contributors }), original));

  failures.row("required ownership", () => {
    type Kind = "executable" | "linked";
    const owned = (entry: Kind, contributor: Kind) => [
      { entry: ".", kind: entry },
      { entry: "./contrib/left", kind: contributor },
    ];
    const required = owned("executable", "linked");
    const admitted = key({ packageOwnership: required });
    assert.equal(
      key({ packageOwnership: [...required].reverse() }),
      admitted,
      "order",
    );
    assert.equal(
      new Set([
        original,
        admitted,
        key({ packageOwnership: owned("linked", "linked") }),
        key({ packageOwnership: owned("executable", "executable") }),
      ]).size,
      4,
      "each requirement has a key of its own",
    );
  });

  for (const [name, change] of [
    ["GOFLAGS", { env: { ...env, GOFLAGS: "-tags=beta" } }],
    ["GOOS", { env: { ...env, GOOS: "windows" } }],
    ["GOARCH", { env: { ...env, GOARCH: "arm64" } }],
    ["GOVERSION", { env: { ...env, GOVERSION: "go1.26.1" } }],
    ["entry", { entry: "./cmd/plugin" }],
    ["ttsc version", { ttscVersion: "1.0.1" }],
    ["compiler version", { tsgoVersion: "7.1.0-dev" }],
  ] satisfies [string, Parameters<typeof key>[0]][])
    failures.row(name, () => assert.notEqual(key(change), original));
  const scratch = at("other-temp");
  const moved = {
    ...env,
    GOTMPDIR: scratch,
    TEMP: scratch,
    TMP: scratch,
    TMPDIR: scratch,
  };
  failures.row("scratch folders", () =>
    assert.equal(key({ env: moved }), original),
  );

  failures.throwIfFailed("computeCacheKey named the wrong build");
};
