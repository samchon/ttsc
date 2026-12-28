import assert from "node:assert/strict";
import path from "node:path";

import type { TtscProjectTreeDiscoveryFilesystem } from "../../../../../packages/unplugin/src/core/discovery/TtscProjectTreeDiscoveryFilesystem";
import { findProjectTsconfigs } from "../../../../../packages/unplugin/src/core/discovery/findProjectTsconfigs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the map of a tree's configs names each project by the path that
 * leads to it, and tells when a part of the tree could not be read.
 *
 * A host keys its cache by this map. A project that is missing from a map that
 * calls itself complete leaves an old result in force.
 *
 * 1. List a tree of folders under the rules of both path grammars.
 * 2. Follow a link that leads back to its own ancestor, and two links to one
 *    project.
 * 3. Refuse the identity of the root, and the listing of a folder.
 *
 * @evidence contracts/testing.md#behavioral-verification findProjectTsconfigs walks authored trees through its filesystem parameter, and the whole answer is compared.
 * @evidence contracts/testing.md#independent-expectations Each tree is written beside the paths it must give. A folder without a config is a candidate, because one can appear there.
 * @evidence contracts/testing.md#distinguishing-cases A cycle against two independent links, a readable against an unreadable folder, a known against an unknown root, and skipped tool folders beside a package.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files, so each system checks both path grammars.
 */
export function test_a_project_map_is_whole_or_says_it_is_not(): void {
  const ledger = new TestFailureLedger();
  for (const [name, tree, expected] of [
    [
      "folders below the root",
      {
        folders: {
          "/repo": [".git", "packages"],
          "/repo/.git": [],
          "/repo/packages": ["app"],
          "/repo/packages/app": [],
        },
        configs: ["/repo/tsconfig.json", "/repo/packages/app/tsconfig.json"],
      },
      {
        candidates: [
          "/repo/packages/app/tsconfig.json",
          "/repo/packages/tsconfig.json",
          "/repo/tsconfig.json",
        ],
        complete: true,
        files: ["/repo/packages/app/tsconfig.json", "/repo/tsconfig.json"],
      },
    ],
    [
      "folders of a Windows drive",
      {
        platform: "win32",
        folders: {
          "C:\\repo": [".ttsc", "packages"],
          "C:\\repo\\.ttsc": [],
          "C:\\repo\\packages": ["app"],
          "C:\\repo\\packages\\app": [],
        },
        configs: [
          "C:\\repo\\tsconfig.json",
          "C:\\repo\\packages\\app\\tsconfig.json",
        ],
      },
      {
        candidates: [
          "C:\\repo\\packages\\app\\tsconfig.json",
          "C:\\repo\\packages\\tsconfig.json",
          "C:\\repo\\tsconfig.json",
        ],
        complete: true,
        files: [
          "C:\\repo\\packages\\app\\tsconfig.json",
          "C:\\repo\\tsconfig.json",
        ],
      },
    ],
    [
      "a linked project with a link back to the root",
      {
        folders: { "/repo": ["linked"], "/repo/linked": ["back-to-root"] },
        links: {
          "/repo": "/physical/repo",
          "/repo/linked": "/external/project",
          "/repo/linked/back-to-root": "/physical/repo",
        },
        configs: ["/repo/linked/tsconfig.json"],
      },
      {
        candidates: ["/repo/linked/tsconfig.json", "/repo/tsconfig.json"],
        complete: true,
        files: ["/repo/linked/tsconfig.json"],
      },
    ],
    [
      "two links to one project",
      {
        folders: { "/repo": ["alias-a", "alias-b"] },
        links: {
          "/repo": "/physical/repo",
          "/repo/alias-a": "/external/project",
          "/repo/alias-b": "/external/project",
        },
        configs: [
          "/repo/alias-a/tsconfig.json",
          "/repo/alias-b/tsconfig.json",
          "/repo/tsconfig.json",
        ],
      },
      {
        candidates: [
          "/repo/alias-a/tsconfig.json",
          "/repo/alias-b/tsconfig.json",
          "/repo/tsconfig.json",
        ],
        complete: true,
        files: [
          "/repo/alias-a/tsconfig.json",
          "/repo/alias-b/tsconfig.json",
          "/repo/tsconfig.json",
        ],
      },
    ],
    [
      "a link below a root whose identity is unknown",
      {
        folders: { "/repo": ["linked"] },
        links: { "/repo": undefined, "/repo/linked": "/external/project" },
        configs: ["/repo/linked/tsconfig.json"],
      },
      { candidates: ["/repo/tsconfig.json"], complete: false, files: [] },
    ],
    [
      "a folder that cannot be listed",
      {
        folders: { "/repo": [".git", "packages"], "/repo/packages": undefined },
        configs: ["/repo/tsconfig.json"],
      },
      {
        candidates: ["/repo/tsconfig.json"],
        complete: false,
        files: ["/repo/tsconfig.json"],
      },
    ],
  ] as [string, IAuthoredTree, ReturnType<typeof findProjectTsconfigs>][])
    ledger.row(name, () =>
      assert.deepEqual(
        findProjectTsconfigs(
          tree.platform === "win32" ? "C:\\repo" : "/repo",
          viewOf(tree),
        ),
        expected,
      ),
    );
  ledger.throwIfFailed("the map of a project tree");
}

/** A tree that exists only in this unit. */
interface IAuthoredTree {
  /** The grammar of its paths; POSIX by default. */
  platform?: "win32";
  /** The names in each folder; undefined when it cannot be listed. */
  folders: Record<string, string[] | undefined>;
  /**
   * The physical address of each link and of the root; undefined when it cannot
   * be told. A tree without this member resolves no name at all.
   */
  links?: Record<string, string | undefined>;
  configs: string[];
}

const viewOf = (tree: IAuthoredTree): TtscProjectTreeDiscoveryFilesystem => {
  const links = tree.links ?? {};
  const paths = tree.platform === "win32" ? path.win32 : path.posix;
  return {
    platform: tree.platform ?? "linux",
    readdir: (location) => {
      if (location in tree.folders && tree.folders[location] === undefined)
        throw Object.assign(new Error("refused"), { code: "EACCES" });
      return (tree.folders[location] ?? []).map((name) => {
        const linked = paths.join(location, name) in links;
        return {
          isDirectory: () => !linked,
          isSymbolicLink: () => linked,
          name,
        };
      });
    },
    ...(tree.links === undefined
      ? {}
      : {
          realpath: (location: string) => {
            const target = location in links ? links[location] : location;
            if (target === undefined) throw new Error("identity unavailable");
            return target;
          },
        }),
    stat: (location) => {
      if (tree.configs.includes(location))
        return { isDirectory: () => false, isFile: () => true };
      if (location in links)
        return { isDirectory: () => true, isFile: () => false };
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  };
};
