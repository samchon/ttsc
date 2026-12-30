import assert from "node:assert/strict";
import path from "node:path";

import type { TtscProjectTreeDiscoveryFilesystem } from "../../../../../packages/unplugin/src/core/discovery/TtscProjectTreeDiscoveryFilesystem";
import { findProjectTsconfigs } from "../../../../../packages/unplugin/src/core/discovery/findProjectTsconfigs";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { resolveProjectSelection } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveProjectSelection";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the search for configs calls itself complete only if it saw every
 * place, and that a module without any config gets the one of its command.
 *
 * A caller may keep a complete answer. A folder that refused an answer can hold
 * a config, while a link to nothing holds none and must not spoil the search.
 *
 * 1. Search a tree in which one entry refuses its kind, its location or its
 *    config, once with "it is gone" and once with "you may not look".
 * 2. Select the config of a module when no folder above it has one.
 *
 * @evidence contracts/testing.md#behavioral-verification The search and the selection run over an authored tree.
 * @evidence contracts/testing.md#independent-expectations The error codes of the operating system say whether a path is absent or unseen, and the unit decides which one each path gives.
 * @evidence contracts/testing.md#distinguishing-cases Each refusal is given at the same path with both meanings.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without a disk. The tree is supplied through the filesystem parameter.
 */
export function test_project_discovery_tells_an_absent_config_from_an_unseen_one(): void {
  const ledger = new TestFailureLedger();
  const refuse = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };
  const search = (props: {
    linked?: string;
    located?: string;
    config?: string;
  }) => {
    const entry = (name: string, linked: boolean) => ({
      isDirectory: () => !linked,
      isSymbolicLink: () => linked,
      name,
    });
    const tree: TtscProjectTreeDiscoveryFilesystem = {
      platform: "linux",
      readdir: (location) =>
        location === "/project"
          ? [
              entry("child", false),
              ...(props.linked === undefined ? [] : [entry("link", true)]),
            ]
          : [],
      realpath: (location) =>
        location === "/project/child" && props.located !== undefined
          ? refuse(props.located)
          : location,
      stat: (location) => {
        if (location === "/project/link") refuse(props.linked!);
        if (location === "/project/child/tsconfig.json" && props.config)
          refuse(props.config);
        return { isDirectory: () => false, isFile: () => true };
      },
    };
    const { complete, files } = findProjectTsconfigs("/project", tree);
    return { complete, files };
  };
  const root = "/project/tsconfig.json";
  const child = "/project/child/tsconfig.json";
  for (const [title, props, expected] of [
    ["a whole tree", {}, { complete: true, files: [child, root] }],
    [
      "a link to nothing",
      { linked: "ENOENT" },
      { complete: true, files: [child, root] },
    ],
    [
      "a link nobody may follow",
      { linked: "EACCES" },
      { complete: false, files: [child, root] },
    ],
    [
      "a folder without a location",
      { located: "EACCES" },
      { complete: false, files: [child, root] },
    ],
    [
      "a config that is gone",
      { config: "ENOENT" },
      { complete: true, files: [root] },
    ],
    [
      "a config nobody may see",
      { config: "EACCES" },
      { complete: false, files: [root] },
    ],
  ] as const)
    ledger.row(title, () => assert.deepEqual(search(props), expected));

  ledger.row("a module without a config", () => {
    const directory = path.resolve("command");
    assert.deepEqual(
      resolveProjectSelection(
        path.resolve("elsewhere", "main.ts"),
        undefined,
        { ...DEFAULT_FILESYSTEM_OPERATIONS, stat: () => refuse("ENOENT") },
        undefined,
        () => directory,
      ),
      { consulted: [], tsconfig: path.join(directory, "tsconfig.json") },
    );
  });
  ledger.throwIfFailed("the search misjudged what it did not see");
}
