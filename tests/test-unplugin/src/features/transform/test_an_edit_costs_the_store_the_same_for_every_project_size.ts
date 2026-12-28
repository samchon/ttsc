import assert from "node:assert/strict";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";
import { interceptFilesystem } from "../../internal/shared-compile/interceptFilesystem";

/**
 * Verifies one edited module costs a store the same operations in a project of
 * two and of forty modules, for its publisher and for its adopter.
 *
 * Each edit touched and measured every stored module, and each adopter read all
 * of them, so a watch became slower with the size of the project
 * (samchon/ttsc#2313).
 *
 * 1. Publish a project twice, so the process knows its store.
 * 2. Edit one module, publish, and list the operations.
 * 3. Adopt that state, list the operations, and read the edited module.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish and adopt through a view that records each operation on the store.
 * @evidence contracts/testing.md#independent-expectations One edit owes its text, its map and one manifest below one new owner. An adoption owes the manifest and one listing of the payloads.
 * @evidence contracts/testing.md#distinguishing-cases Two against forty modules, the edited text against the unchanged ones, and a publication against an adoption.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a temporary store for each size. Every text is a lazy read, as the output spill leaves them.
 */
export async function test_an_edit_costs_the_store_the_same_for_every_project_size(): Promise<void> {
  const ledger = new TestFailureLedger();
  const costs: Awaited<ReturnType<typeof editOneModule>>[] = [];
  for (const modules of [2, 40])
    await ledger.rowAsync(`${modules} modules`, async () => {
      const cost = await editOneModule(modules);
      costs.push(cost);
      assert.deepEqual(cost.reads, ["m0.ts"], "one text is read, once");
      assert.deepEqual(cost.adopt, ["readFile", "readdir"]);
      assert.deepEqual(
        cost.publish.filter((name) => name.startsWith("owner:")),
        ["owner:wx"],
        "one owner is created, and only if there is none",
      );
      assert.equal(
        cost.publish.filter((name) => name === "writeFile").length,
        3,
        "one text, its map and the manifest",
      );
    });
  ledger.row("both sizes", () => assert.deepEqual(costs[1], costs[0]));
  ledger.throwIfFailed("the cost of one edit");
}

/** Edit one of `modules` modules, and list what its state costs the store. */
async function editOneModule(modules: number) {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const calls: string[] = [];
  const io = interceptFilesystem((method, args, call) => {
    if (method === "writeFile" && path.basename(String(args[0])) === "owner") {
      const options = args[2] as { flag?: string } | undefined;
      calls.push(`owner:${options?.flag}`);
    } else calls.push(method);
    return call();
  });
  const text = (name: string, revision: number): string =>
    `export const id = "${name}:${revision}";\n`;
  const map = (name: string, revision: number) => ({
    version: 3 as const,
    names: [],
    sources: [name],
    sourcesContent: [text(name, revision)],
    mappings: "AAAA",
  });
  const reads: string[] = [];
  const typescript: Record<string, string> = {};
  const sourceMaps: Record<string, ReturnType<typeof map>> = {};
  const define = (name: string, revision: number): void => {
    Object.defineProperty(typescript, name, {
      configurable: true,
      enumerable: true,
      get: () => {
        reads.push(name);
        return text(name, revision);
      },
    });
    Object.defineProperty(sourceMaps, name, {
      configurable: true,
      enumerable: true,
      get: () => map(name, revision),
    });
  };
  const publish = (state: string): Promise<void> =>
    store.publish(
      identity,
      state.repeat(32),
      {
        ...store.publication(),
        result: { type: "success", typescript, sourceMaps },
      },
      { io },
    );
  for (let index = 0; index < modules; index++) define(`m${index}.ts`, 0);
  await publish("1");
  // The second publication fills what a process remembers of its store.
  define("m0.ts", 1);
  await publish("2");
  define("m0.ts", 2);
  reads.length = 0;
  calls.length = 0;
  await publish("3");
  const published = calls.splice(0).sort();
  const read = [...reads];

  const claim = await store.adopt(identity, "3".repeat(32), { io });
  const adopted = calls.splice(0).sort();
  if (claim?.kind === "compile") claim.release();
  assert.ok(claim?.kind === "adopt");
  const { result } = claim.publication;
  assert.ok(result.type === "success");
  assert.equal(result.typescript["m0.ts"], text("m0.ts", 2));
  assert.deepEqual(result.sourceMaps?.["m0.ts"], map("m0.ts", 2));
  return { adopt: adopted, publish: published, reads: read };
}
