import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { installViteDependencyScanPlugins } from "../../../../../packages/unplugin/src/core/vite/installViteDependencyScanPlugins";
import { reloadImporters } from "../../../../../packages/unplugin/src/core/vite/reloadImporters";
import { sendFullReload } from "../../../../../packages/unplugin/src/core/vite/sendFullReload";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies an update reaches every Vite environment that can take it, and that
 * a group of modules is watched exactly as long as one of them needs it.
 *
 * An environment may have no graph, no channel or no way to reload a module. If
 * one of them stopped the others, a page would keep old code. A group that
 * outlived its modules would reload pages for a program nobody serves.
 *
 * 1. Send reloads through missing, shared, broken and working channels.
 * 2. Share one esbuild configuration between two environments.
 * 3. Group two modules whose dependency check fails, edit their input, and then
 *    move both modules out of the group.
 *
 * @evidence contracts/testing.md#behavioral-verification The reload, installation and watch operations of the adapter run against host doubles and real files.
 * @evidence contracts/testing.md#independent-expectations Vite's own contract names what each environment has to receive, and the unit counts what arrives.
 * @evidence contracts/testing.md#distinguishing-cases A channel that fails is followed by one that works, and an edit reaches a grouped module but not one that left.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The watch is a supplied operation, and no Vite server starts.
 */
export async function test_vite_updates_leave_no_environment_or_group_behind(): Promise<void> {
  const sends: string[] = [];
  const channel = (name: string) => ({
    send: () => void sends.push(name),
  });
  const sent = (action: () => void): string[] => {
    sends.length = 0;
    action();
    return [...sends];
  };
  const shared = channel("shared");
  assert.deepEqual(
    sent(() =>
      sendFullReload({
        environments: {
          client: { hot: shared },
          ssr: { hot: shared },
          bare: {},
          edge: { hot: channel("edge") },
        },
        ws: channel("ws"),
      }),
    ),
    ["shared", "edge"],
  );
  assert.deepEqual(
    sent(() =>
      sendFullReload({
        ws: {
          send: () => {
            throw new Error("the socket is closed");
          },
        },
        hot: channel("hot"),
      }),
    ),
    ["hot"],
  );
  const importers = new Set([path.resolve("main.ts")]);
  const reloaded: string[] = [];
  assert.deepEqual(
    sent(() =>
      reloadImporters(
        {
          environments: {
            bare: {},
            client: {
              hot: channel("client"),
              moduleGraph: {
                getModulesByFile: (file) => new Set([{ file }]),
                invalidateModule: () => void reloaded.push("invalidated"),
              },
            },
          },
        },
        importers,
      ),
    ),
    ["client"],
    "an environment that cannot reload one module reloads the page",
  );
  assert.deepEqual(reloaded, ["invalidated"]);

  const esbuildOptions: NonNullable<
    NonNullable<
      Parameters<typeof installViteDependencyScanPlugins>[0]["optimizeDeps"]
    >["esbuildOptions"]
  > = {};
  installViteDependencyScanPlugins(
    {
      command: "serve",
      optimizeDeps: { esbuildOptions },
      environments: { ssr: { optimizeDeps: { esbuildOptions } } },
    },
    () => true,
    async () => undefined,
    "esbuild",
  );
  assert.deepEqual(
    esbuildOptions.plugins?.map((plugin) => plugin.name),
    ["ttsc-dependency-scan", "ttsc-dependency-transform"],
  );

  const root = TestProject.physicalPath(
    TestProject.createProject({
      "first.ts": "export {};\n",
      "second.ts": "export {};\n",
      "shared.d.ts": "export {};\n",
    }),
  );
  const at = (name: string): string => path.join(root, name);
  const observe = (file: string): TtscWatchInput => ({
    evidence: {
      identity: pathIdentityKey(file, createHostPathIdentityContext()),
      missing: false,
      state: { codec: "host", hash: hostInputStateHash(file)! },
    },
    file,
  });
  let signal: ((event: string, file: string | null) => void) | undefined;
  const watch = createViteServeInputWatch({
    poll: () => ({ close: () => undefined }),
    watch: (_root, listener) => {
      signal = listener;
      return { close: () => undefined };
    },
  });
  const owner = at("record.json");
  const join = (importer: string, inputs: readonly TtscWatchInput[]) =>
    watch.replaceGeneration!(
      importer,
      watch.begin(),
      owner,
      at("tsconfig.json"),
      inputs,
      [],
      () => {
        throw new Error("the graph is gone");
      },
    );
  const inputs = [observe(at("shared.d.ts"))];
  const invalidated = new Set<string>();
  try {
    assert.equal(join(at("first.ts"), inputs), false, "no server watches");
    watch.attach({
      config: { root },
      moduleGraph: {
        getModulesByFile: (file) => new Set([{ file }]),
        invalidateModule: (node) =>
          void invalidated.add(path.resolve((node as { file: string }).file)),
      },
    });
    assert.equal(join(at("first.ts"), []), false, "nothing to share");
    assert.equal(join(owner, inputs), false, "an owner is no member");
    const members = [at("first.ts"), at("second.ts")];
    for (const member of members) assert.equal(join(member, inputs), true);
    const edit = (): void => {
      fs.appendFileSync(at("shared.d.ts"), "export type T = 1;\n");
      signal!("change", "shared.d.ts");
    };
    edit();
    await waitFor(
      () => invalidated.size === 2,
      "a check that fails must count both modules as dependents",
    );
    assert.deepEqual([...invalidated].sort(), members);

    invalidated.clear();
    for (const member of members)
      watch.replace(member, [], false, watch.begin());
    edit();
    await observerWaves();
    assert.deepEqual([...invalidated], [], "the group left with its modules");
  } finally {
    await watch.dispose();
  }
}
