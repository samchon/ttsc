import assert from "node:assert/strict";
import path from "node:path";

import { next as wrapNext } from "../../../../../packages/unplugin/src/core/next/next";
import { unplugin } from "../../../../../packages/unplugin/src/core/unplugin";
import esbuild from "../../../../../packages/unplugin/src/esbuild";
import farm from "../../../../../packages/unplugin/src/farm";
import root from "../../../../../packages/unplugin/src/index";
import next from "../../../../../packages/unplugin/src/next";
import rolldown from "../../../../../packages/unplugin/src/rolldown";
import rollup from "../../../../../packages/unplugin/src/rollup";
import rspack from "../../../../../packages/unplugin/src/rspack";
import vite from "../../../../../packages/unplugin/src/vite";
import webpack from "../../../../../packages/unplugin/src/webpack";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies each bundler entry hands out the plugin of the bundler it is named
 * after.
 *
 * An entry is one line that picks an adapter, and its type is written on the
 * same line. An entry copied from another bundler compiles, and its host then
 * calls hooks the plugin does not have.
 *
 * 1. Create the plugin of each entry that returns its hooks, and require the row
 *    of hooks that no other entry has.
 * 2. Apply the webpack and Rspack plugins to a compiler, and require the transform
 *    loader of that host.
 * 3. Require the Next entry and the root to hand out the wrapper and the adapters.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the default export of each entry as a bundler config does and reads the hooks and the module rule it hands to the host.
 * @evidence contracts/testing.md#independent-expectations The hook names are those the hosts document: esbuild's setup, the configureServer of Vite and Farm 2, Rollup's cached-module question, Farm's updateModules. The loader folders are unplugin's, one per host.
 * @evidence contracts/testing.md#distinguishing-cases Every entry is told from each of the others by the whole row of hooks, and webpack from Rspack by the loader. The entries of Bun, its preload, Turbopack and the API are called by the units of those adapters.
 * @evidence contracts/testing.md#execution-ownership One source unit with a compiler of plain hooks. No bundler, compiler or watcher starts, and each compiler releases its cache by its own shutdown.
 */
export function test_each_entry_hands_out_the_plugin_of_its_own_bundler(): void {
  const ledger = new TestFailureLedger();

  // 1. The hooks that tell the bundlers apart.
  const hooks = [
    "setup",
    "configureServer",
    "shouldTransformCachedModule",
    "closeWatcher",
    "updateModules",
  ];
  for (const [name, plugin, expected] of [
    ["esbuild", esbuild(), ["setup"]],
    [
      "vite",
      vite(),
      ["configureServer", "shouldTransformCachedModule", "closeWatcher"],
    ],
    ["rollup", rollup(), ["shouldTransformCachedModule", "closeWatcher"]],
    ["rolldown", rolldown(), ["closeWatcher"]],
    ["farm", farm(), ["configureServer", "updateModules"]],
  ] as const)
    ledger.row(`hooks: ${name}`, () =>
      assert.deepEqual(
        hooks.filter((hook) => hook in plugin),
        expected,
        name,
      ),
    );

  // 2. The loader one compiler runs.
  for (const [name, entry] of [
    ["webpack", webpack],
    ["rspack", rspack],
  ] as const) {
    ledger.row(`loader: ${name}`, () => {
      const rules: IRule[] = [];
      let shutdown: (() => void) | undefined;
      const hook = { tap: () => undefined, tapPromise: () => undefined };
      const compiler = {
        hooks: {
          done: hook,
          make: hook,
          shutdown: {
            tap: (_name: string, callback: () => void) => (shutdown = callback),
          },
          watchClose: hook,
        },
        options: { module: { rules } },
        rspack: { experiments: {} },
      };
      entry().apply(compiler as never);
      try {
        const loaders = rules.flatMap((rule) =>
          rule.use({ resource: path.resolve("main.ts") }),
        );
        assert.ok(
          loaders.some(({ loader }) =>
            loader.endsWith(path.join(name, "loaders", "transform")),
          ),
          `${name}: ${loaders.map(({ loader }) => loader).join(", ")}`,
        );
      } finally {
        shutdown?.();
      }
    });
  }

  // 3. The entries that add nothing of their own.
  ledger.row("next entry", () => assert.equal(next, wrapNext));
  ledger.row("root entry", () => assert.equal(root, unplugin));
  ledger.throwIfFailed("bundler entry dispatch checks failed");
}

/** A module rule as both compilers ask it. */
interface IRule {
  use(data: { resource: string }): { loader: string }[];
}
