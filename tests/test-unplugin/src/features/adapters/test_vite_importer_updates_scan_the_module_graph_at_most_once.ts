import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ViteDevServerLike } from "../../../../../packages/unplugin/src/core/vite/ViteDevServerLike";
import type { ViteModuleNodeLike } from "../../../../../packages/unplugin/src/core/vite/ViteModuleNodeLike";
import { invalidateImporters } from "../../../../../packages/unplugin/src/core/vite/invalidateImporters";
import { reloadImporters } from "../../../../../packages/unplugin/src/core/vite/reloadImporters";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one importer update scans Vite's file map once however many
 * importers miss their exact lookup, and not at all when they hit it.
 *
 * An edited type reaches every importer at once. A scan for each of them
 * resolved the identity of every module in the graph as often as there were
 * importers.
 *
 * 1. Invalidate and reload eight importers of a twelve-module graph whose exact
 *    lookup misses.
 * 2. Do the same where the exact lookup hits.
 * 3. Compare the scans and the delivered nodes.
 *
 * @evidence contracts/testing.md#behavioral-verification invalidateImporters and reloadImporters run whole over a graph whose file map counts its iterations.
 * @evidence contracts/testing.md#independent-expectations Eight authored files name the eight expected nodes. A miss needs one index of the graph, and a hit needs none.
 * @evidence contracts/testing.md#distinguishing-cases Both operations meet a missing and a hitting exact lookup, and four modules of the graph are no importer.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary files and a structural server. No Vite server starts.
 */
export async function test_vite_importer_updates_scan_the_module_graph_at_most_once(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-vite-index-"));
  const files = Array.from({ length: 12 }, (_, index) => {
    const file = path.join(root, `mod${index}.ts`);
    fs.writeFileSync(file, `export const v = ${index};\n`);
    return file;
  });
  const nodes = files.map((file, id) => ({ id, file }) as ViteModuleNodeLike);
  let scans = 0;
  class CountingModuleMap extends Map<string, Set<ViteModuleNodeLike>> {
    public override [Symbol.iterator](): MapIterator<
      [string, Set<ViteModuleNodeLike>]
    > {
      scans += 1;
      return super[Symbol.iterator]();
    }
  }
  const map = new CountingModuleMap(
    files.map((file, index) => [file, new Set([nodes[index]!])]),
  );
  const importers = new Set(files.slice(0, 8));
  for (const [name, update] of [
    ["invalidate", invalidateImporters],
    ["reload", reloadImporters],
  ] as const)
    for (const hits of [false, true]) {
      const delivered: ViteModuleNodeLike[] = [];
      const deliver = (node: ViteModuleNodeLike) => void delivered.push(node);
      const server: ViteDevServerLike = {
        moduleGraph: {
          getModulesByFile: (file) =>
            hits ? map.get(path.resolve(file)) : undefined,
          fileToModulesMap: map,
          ...(name === "invalidate" ? { invalidateModule: deliver } : {}),
        },
        reloadModule: async (node) => deliver(node),
      };
      scans = 0;
      update(server, importers);
      // A reload reaches its host in a later microtask.
      await new Promise((resolve) => setImmediate(resolve));
      const row = `${name}, ${hits ? "exact" : "missing"} lookup`;
      assert.equal(scans, hits ? 0 : 1, `${row}: scans of the file map`);
      assert.deepEqual(delivered, nodes.slice(0, 8), row);
    }
}
