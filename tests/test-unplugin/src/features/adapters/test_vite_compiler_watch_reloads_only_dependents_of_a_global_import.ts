import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { createViteServeWatchHooks } from "../../../../../packages/unplugin/src/core/vite/createViteServeWatchHooks";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";

/**
 * Verifies an edit to a file a global declaration's file imports reloads only
 * the modules that depend on it, and an edit to the declaration's file reloads
 * every other module.
 *
 * A file with `declare global` that imported a helper used to list the helper's
 * whole import closure in `graph.globals`, and every served module without a
 * complete dependency declaration takes the globals as inputs, so one edit to
 * the helper reloaded each of them (samchon/ttsc#2167). The driver now lists a
 * global's file and the files its declared type comes from;
 * TestTransformGraphGlobalsFollowDeclaredTypes proves that list for an
 * intrinsic type is the declaration's file alone. This test takes that list and
 * counts what Vite reloads.
 *
 * 1. Deliver three modules, the global's file, an importer of the helper's
 *    importer and an unrelated module, under the published list, and edit the
 *    helper: require `reloadModule` for the two dependents only.
 * 2. Repeat under the import closure the driver used to publish: the unrelated
 *    module reloads too.
 * 3. Edit the global's file under the published list: require every other module
 *    to reload; Vite updates the edited module itself.
 *
 * @evidence contracts/testing.md#behavioral-verification The production delivery hook, the Vite serve watch and its HMR path run over real files; reloads are counted on the environment's own `reloadModule`.
 * @evidence contracts/testing.md#independent-expectations The authored edges decide which modules reach the helper; the published list is the one the driver test asserts for an intrinsic global.
 * @evidence contracts/testing.md#distinguishing-cases The unrelated module separates the published list from the closure, and the edit to the global's file separates a global input from an ordinary one.
 * @evidence contracts/testing.md#execution-ownership Uses the watch's injected observer and an environment double; each run disposes its watch, and the runner owns the temporary root.
 */
export async function test_vite_compiler_watch_reloads_only_dependents_of_a_global_import(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-vite-global-import-"),
  );
  const config = path.join(root, "tsconfig.json");
  const file = (name: string) => path.join(root, name);
  const sources: Record<string, string> = {
    "global.ts":
      'import { value } from "./value";\ndeclare global { var answer: number | undefined }\nglobalThis.answer = value;\n',
    "value.ts":
      'import { helper } from "./helper";\nexport const value: number = helper();\n',
    "helper.ts": "export const helper = (): number => 1;\n",
    "user.ts": 'import { value } from "./value";\nexport const user = value;\n',
    "other.ts": "export const other = 1;\n",
  };
  fs.writeFileSync(config, '{"include":["*.ts"]}');
  const modules = ["global.ts", "user.ts", "other.ts"];

  const run = async (globals: string[], edited: string) => {
    for (const [name, text] of Object.entries(sources))
      fs.writeFileSync(file(name), text);
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: readProjectMembershipPolicy(config),
      projectRoot: root,
      tsconfig: config,
      result: {
        type: "success",
        typescript: Object.fromEntries(
          modules.map((name) => [name, sources[name]!]),
        ),
        graph: {
          edges: {
            "global.ts": ["value.ts"],
            "value.ts": ["helper.ts"],
            "user.ts": ["value.ts"],
            "other.ts": [],
            "helper.ts": [],
          },
          globals,
          configs: ["tsconfig.json"],
        },
      },
    };
    let signal: ((event: string, file: string | null) => void) | undefined;
    const watch = createViteServeInputWatch({
      watch(_root, listener) {
        signal = listener;
        return { close() {} };
      },
      poll: () => ({ close() {} }),
    });
    const reloaded: string[] = [];
    watch.attach({
      config: { root, server: { hmr: {} } },
      environments: {
        client: {
          hot: { send: () => undefined },
          moduleGraph: {
            getModulesByFile: (name: string) => new Set([{ file: name }]),
            invalidateModule: () => undefined,
          },
          reloadModule: async (node: object) => {
            reloaded.push(path.basename((node as { file: string }).file));
          },
        },
      },
    });
    try {
      for (const name of modules) {
        const importer = file(name);
        notifyWatchInputs(
          createViteServeWatchHooks(
            "serve",
            true,
            watch,
            importer,
            watch.begin(),
          ),
          cached,
          importer,
          {
            consulted: [config],
            filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
            tsconfig: config,
          },
        );
      }
      fs.writeFileSync(
        file(edited),
        `${sources[edited]}export const moved = 2;\n`,
      );
      assert.ok(signal);
      signal("change", edited);
      // One event reloads all of its importers in one pass, a microtask apart.
      await waitFor(() => reloaded.length !== 0, "a reload");
      return reloaded.sort();
    } finally {
      await watch.dispose();
    }
  };

  assert.deepEqual(await run(["global.ts"], "helper.ts"), [
    "global.ts",
    "user.ts",
  ]);
  assert.deepEqual(
    await run(["global.ts", "value.ts", "helper.ts"], "helper.ts"),
    ["global.ts", "other.ts", "user.ts"],
  );
  assert.deepEqual(await run(["global.ts"], "global.ts"), [
    "other.ts",
    "user.ts",
  ]);
}
