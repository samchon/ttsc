import assert from "node:assert/strict";
import fs from "node:fs";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies the output of a source outside the project is served while the
 * compiler's own record of that source holds, and only then.
 *
 * The walk of a project never sees such a source. A hash that is taken after
 * the compile proves the file of that moment, not the one that was compiled.
 *
 * 1. Deliver two such sources twice, with and without their nodes in the graph.
 * 2. Leave out the record of one source, and require the refusal to name it.
 * 3. Edit that source, and require a compile for it and none for a module.
 * 4. Record the new content, and deliver its new output.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc, the capture of outside inputs and the choice of the cache run over real files and one handwritten answer.
 * @evidence contracts/testing.md#independent-expectations Each output is a literal of the answer. The test knows which record it left out and which file it edited, and no module of the project imports either source.
 * @evidence contracts/testing.md#distinguishing-cases A source with and without a node, a missing against an outdated record, the edited source against a module that does not use it, and an output that is only a declaration.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs, so the new generation is written by the test.
 */
export async function test_an_output_outside_the_project_rests_on_its_own_proof(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const { at, cache, digest, key, modules, root } = fixture;
  const outside = [0, 1].map(
    (index) => `node_modules/external-${index}/index.ts`,
  );
  const [edited, untouched] = outside.map(at) as [string, string];
  TestProject.writeFiles(root, {
    ...Object.fromEntries(outside.map((name) => [name, fixture.source])),
    "node_modules/emitted.d.ts": "export declare const emitted: number;\n",
  });
  const names = [...fixture.names, ...outside];
  const files = names.map(at);
  const generation = (
    props: {
      code?: string;
      nodes?: readonly string[];
      proven?: readonly string[];
    } = {},
  ): TtscCachedProjectTransform =>
    fixture.observe({
      dependencies: undefined,
      graph: {
        configs: [],
        edges: Object.fromEntries(
          (props.nodes ?? fixture.names).map((name) => [name, []]),
        ),
        globals: [],
        inputHashes: Object.fromEntries(
          (props.proven ?? names).map((name) => [name, digest(at(name))]),
        ),
        inputRealpaths: Object.fromEntries(
          names.map((name) => [name, fs.realpathSync.native(at(name))]),
        ),
      },
      typescript: {
        ...fixture.answer().typescript,
        [outside[0]!]: props.code ?? 'export const external0 = "PROBED";\n',
        [outside[1]!]: 'export const external1 = "PROBED";\n',
        "node_modules/emitted.d.ts": "export declare const emitted: string;\n",
      },
    });
  const refusals = (cached: TtscCachedProjectTransform) => {
    const { complete, failures } = captureExternalInputSnapshot(
      cached,
      [edited],
      undefined,
    );
    assert.equal(complete, false);
    return failures.entries.map(({ domain, kind, path }) => ({
      domain,
      kind,
      path,
    }));
  };
  const ledger = new TestFailureLedger();
  try {
    for (const [name, nodes] of [
      ["sources with nodes", names],
      ["sources without nodes", fixture.names],
    ] as const)
      await ledger.rowAsync(name, async () => {
        const cached = generation({ nodes });
        assert.deepEqual(
          Object.keys(cached.inputHashes).filter((input) =>
            input.startsWith("node_modules/"),
          ),
          [],
          "an output adds no file to the walk of the project",
        );
        const captured = captureExternalInputSnapshot(
          cached,
          [edited, untouched],
          undefined,
        );
        assert.equal(captured.complete, true);
        assert.deepEqual(captured.failures.entries, []);
        const kept = fixture.keep(cached);
        for (const round of ["first", "second"]) {
          const outputs: (string | undefined)[] = [];
          for (const file of files)
            outputs.push((await fixture.deliver(file))?.code);
          assert.deepEqual(
            outputs,
            [
              ...modules.map(() => fixture.code),
              'export const external0 = "PROBED";\n',
              'export const external1 = "PROBED";\n',
            ],
            round,
          );
          assert.equal(cache.get(key), kept, round);
        }
      });
    ledger.row("a source without a record", () =>
      assert.deepEqual(
        refusals(
          generation({ proven: names.filter((name) => name !== outside[0]) }),
        ),
        [{ domain: "external", kind: "graph-proof-missing", path: edited }],
        "a later read cannot stand for the missing record",
      ),
    );
    await ledger.rowAsync("a source edited after its record", async () => {
      const cached = generation();
      const kept = fixture.keep(cached);
      for (const file of [modules[0]!, edited]) await fixture.deliver(file);
      fs.appendFileSync(edited, "// edited after its record\n");
      assert.deepEqual(refusals(cached), [
        { domain: "external", kind: "graph-content-changed", path: edited },
      ]);
      // A module that does not depend on the edited source keeps its output,
      // with or without watches (samchon/ttsc#1971).
      assert.equal(fixture.action(cached, kept, modules[0]!), "serve");
      assert.equal(fixture.action(cached, kept, edited), "capture");
      assert.equal(cache.has(key), false, "the generation is given up");

      const next = 'export const external0 = "PROBED-AFTER";\n';
      const fresh = fixture.keep(generation({ code: next }));
      assert.equal((await fixture.deliver(edited))?.code, next);
      assert.equal((await fixture.deliver(modules[0]!))?.code, fixture.code);
      assert.equal(cache.get(key), fresh);
    });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("the outputs outside a project");
}
