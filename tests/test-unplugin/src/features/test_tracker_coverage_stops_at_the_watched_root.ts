import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { coveringWatchRoot } from "../../../../packages/unplugin/src/core/transform/tracker/coveringWatchRoot";
import { pathTraversesSymbolicLink } from "../../../../packages/unplugin/src/core/transform/tracker/pathTraversesSymbolicLink";

/**
 * Verifies a tracker keeps covering an input below a linked root, and still
 * refuses one below a link inside the root (samchon/ttsc#1459).
 *
 * The walk examined every component up to the volume root, so a project below a
 * link, every macOS temporary directory among them, covered nothing: every
 * delivery re-read each candidate and input. A link at or above the watched
 * directory is re-checked by identity on every delivery instead, so only the
 * components between the input and the root decide.
 *
 * 1. With an lstat double in which `/var`, an ancestor of the project root, is a
 *    link, assert an input below the root does not traverse a link when the
 *    root is given, and does when it is not.
 * 2. Assert an input below a link inside the root traverses one, and an input
 *    outside the root is examined all the way up.
 * 3. Name the directory whose recursive watch may stand for an external one, in
 *    both path grammars, and refuse every root that holds the project.
 *
 * @evidence contracts/testing.md#behavioral-verification pathTraversesSymbolicLink excludes ancestors at/above a watched root but still detects interior links and examines outside inputs to the volume root.
 * @evidence contracts/testing.md#independent-expectations An authored lstat double names exactly two links; literal boolean expectations follow root containment, independently of traversal or memo computation.
 * @evidence contracts/testing.md#distinguishing-cases The same input differs with versus without root, an interior link still rejects coverage, and an outside input does not inherit the project cutoff. Covering roots contrast nested installs, the nearest package, a workspace holding the project, names sharing a prefix, a leading double dot, another drive and no package.
 * @evidence contracts/testing.md#execution-ownership Calls pathTraversesSymbolicLink with a fresh memo and injected filesystem per assertion; these synthetic link semantics need no actual OS link or watcher.
 */
export async function test_tracker_coverage_stops_at_the_watched_root(): Promise<void> {
  const root = path.resolve("/var/tmp/project");
  const links = new Set([
    path.resolve("/var"),
    path.join(root, "node_modules", "linked"),
  ]);
  const filesystem = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat: (location: string) =>
      ({
        isDirectory: () => true,
        isFile: () => false,
        isSymbolicLink: () => links.has(path.resolve(location)),
        nlink: 1n,
      }) as never,
  };
  const memo = () => new Map<string, boolean>();
  const input = path.join(root, "src", "main.ts");

  assert.equal(
    pathTraversesSymbolicLink(input, filesystem, memo(), root),
    false,
    "the root's own ancestors are the root's identity check's business",
  );
  assert.equal(
    pathTraversesSymbolicLink(input, filesystem, memo()),
    true,
    "without a root, every component up to the volume root counts",
  );
  assert.equal(
    pathTraversesSymbolicLink(
      path.join(root, "node_modules", "linked", "index.d.ts"),
      filesystem,
      memo(),
      root,
    ),
    true,
    "a link inside the root still moves an input silently",
  );
  assert.equal(
    pathTraversesSymbolicLink(
      path.resolve("/var/tmp/elsewhere/index.d.ts"),
      filesystem,
      memo(),
      root,
    ),
    true,
    "an input outside the root is examined all the way up",
  );
  assertCoveringRoots();
}

/** The one directory whose recursive watch may stand for an external one. */
function assertCoveringRoots(): void {
  // Written for POSIX; the Windows spelling of each row must answer alike.
  const manifests = [
    "/home/user/package.json",
    "/work/shared/package.json",
    "/work/shared/nested/package.json",
    "/store/node_modules/a/package.json",
  ];
  const rows: [string, string, string | undefined, string | undefined][] = [
    [
      "the outermost install wins over the nested one and its packages",
      "/store/node_modules/a/node_modules/b/lib",
      "/home/user/project",
      "/store/node_modules",
    ],
    [
      "the install itself",
      "/store/node_modules",
      undefined,
      "/store/node_modules",
    ],
    [
      "the nearest package of authored source",
      "/work/shared/nested/src/types",
      "/home/user/project",
      "/work/shared/nested",
    ],
    [
      "a package holding the project is the workspace",
      "/home/user/other/src",
      "/home/user/project",
      undefined,
    ],
    [
      "a name the project's only begins with holds nothing",
      "/work/shared/src",
      "/work/shared-app",
      "/work/shared",
    ],
    [
      "a project whose name begins with two dots is still inside",
      "/work/shared/src",
      "/work/shared/..app",
      undefined,
    ],
    ["no package anywhere", "/data/types", "/home/user/project", undefined],
    ["without a project", "/work/shared/src", undefined, "/work/shared"],
  ];
  for (const platform of ["linux", "win32"] as const) {
    const spell = (location: string): string =>
      platform === "win32" ? `C:${location.replaceAll("/", "\\")}` : location;
    const present = new Set(manifests.map(spell));
    const probed: string[] = [];
    const filesystem = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      exists: (location: string) => {
        probed.push(location);
        return present.has(location);
      },
      platform,
    };
    const packages = new Map<string, boolean>();
    for (const [label, directory, project, expected] of rows)
      assert.equal(
        coveringWatchRoot(
          spell(directory),
          project === undefined ? undefined : spell(project),
          packages,
          filesystem,
        ),
        expected === undefined ? undefined : spell(expected),
        `${platform}: ${label}`,
      );
    assert.equal(
      new Set(probed).size,
      probed.length,
      `${platform}: directories of one tracker probe a package once`,
    );
  }
  assert.equal(
    coveringWatchRoot("D:\\store\\node_modules\\a", "C:\\project", new Map(), {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      platform: "win32",
    }),
    "D:\\store\\node_modules",
    "another drive never holds the project",
  );
}
