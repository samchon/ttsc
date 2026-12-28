import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that the build names each package that a publish script leaves out,
 * repeats or publishes before something its installation resolves.
 *
 * A package published before its `ttsc` peer cannot be installed until the
 * script reaches `ttsc`, and stays broken if a later command fails.
 *
 * 1. Judge a sound script of three commands: nothing is wrong.
 * 2. Leave a package out, repeat one and swap two commands: each answer names the
 *    package, and what it needs.
 * 3. Publish two dependent packages in one command: only a recursive command sorts
 *    them, and only by an entry that pnpm sorts by.
 *
 * @evidence contracts/testing.md#behavioral-verification The operation that `config/build.mjs` runs on the release scripts judges authored scripts and manifests.
 * @evidence contracts/testing.md#independent-expectations Each script and its faults are written out, and pnpm's documentation names the entries that a recursive command sorts by.
 * @evidence contracts/testing.md#distinguishing-cases An omission, a repetition, a late platform package, a late peer, and one command that is not recursive, sorts by nothing or sorts by a development entry.
 * @evidence contracts/testing.md#execution-ownership One in-process unit judges values in memory. The build judges the real scripts.
 */
export function test_publish_script_releases_each_package_after_what_it_needs(): void {
  const { findPublishFaults } = createRequire(import.meta.url)(
    fileURLToPath(
      new URL("../../../../../config/package-manifests.cjs", import.meta.url),
    ),
  ) as {
    findPublishFaults(script: string, packages: IPublished[]): string[];
  };
  const native = "pnpm --filter=./packages/tool-* -r publish --tag next";
  const tool = "pnpm --filter tool publish --tag next";
  const rest =
    "pnpm --filter=./packages/* --filter=!./packages/tool-* --filter=!tool -r publish --tag next";
  const packages = (addon: IManifest = {}): IPublished[] => [
    { folder: "tool-linux", manifest: { name: "@demo/tool-linux" } },
    {
      folder: "tool",
      manifest: {
        name: "tool",
        dependencies: { external: "1" },
        optionalDependencies: { "@demo/tool-linux": "1" },
      },
    },
    {
      folder: "addon",
      manifest: { name: "@demo/addon", ...addon },
    },
    {
      folder: "plugin",
      manifest: { name: "@demo/plugin", peerDependencies: { tool: "1" } },
    },
  ];
  const plugin = { "@demo/plugin": "1" };
  const pair = "pnpm --filter=@demo/addon --filter=@demo/plugin publish";

  const ledger = new TestFailureLedger();
  for (const [name, commands, faults, addon] of [
    // 1.
    ["a sound script", [native, tool, rest], []],
    // 2.
    [
      "no command for the rest",
      [native, tool],
      ["@demo/addon: published 0 times", "@demo/plugin: published 0 times"],
    ],
    [
      "a package in two commands",
      [native, tool, rest.replace(" --filter=!tool", "")],
      ["tool: published 2 times"],
    ],
    [
      "a late platform package",
      [tool, native, rest],
      ["tool: not published after @demo/tool-linux"],
    ],
    [
      "a late peer",
      [native, rest, tool],
      ["@demo/plugin: not published after tool"],
    ],
    // 3.
    [
      "a dependency in one recursive command",
      [native, tool, rest],
      [],
      { dependencies: plugin },
    ],
    [
      "a peer in one recursive command",
      [native, tool, rest],
      ["@demo/addon: not published after @demo/plugin"],
      { peerDependencies: plugin },
    ],
    [
      "a peer that is a development entry too",
      [native, tool, rest],
      [],
      { devDependencies: plugin, peerDependencies: plugin },
    ],
    [
      "a dependency in one plain command",
      [native, tool, pair],
      ["@demo/addon: not published after @demo/plugin"],
      { dependencies: plugin },
    ],
  ] as [string, string[], string[], IManifest?][])
    ledger.row(name, () =>
      assert.deepEqual(
        findPublishFaults(commands.join(" && "), packages(addon)),
        faults,
      ),
    );
  ledger.throwIfFailed("a publish script is judged wrongly");
}

interface IPublished {
  folder: string;
  manifest: IManifest & { name: string };
}

interface IManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}
