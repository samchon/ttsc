import assert from "node:assert/strict";
import path from "node:path";

import { projectInputCompilerOutputContains } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputCompilerOutputContains";

/**
 * Verifies output overlap asks about each compiler file at most once per
 * transaction, regardless of how many project inputs share that output.
 *
 * 1. Query 1,000 declarations under an output containing the last compiler file.
 * 2. Start a new identity transaction with the compiler file outside that output.
 * 3. Check the contained-project and adjacent-path controls without a scan.
 * 4. Replace compiler membership, output files and alias targets independently.
 * 5. Change a shared product's spelling under both directory case policies.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production output-directory classifier and counts its containment questions to the supplied identity operation by observed path.
 * @evidence contracts/testing.md#independent-expectations Literal sibling paths and the explicit last-member position establish which directory contains a compiler file. One scan of 1,000 inputs is enough for each of the separately observed membership populations.
 * @evidence contracts/testing.md#distinguishing-cases Overlap and product-only claims reuse their scan. A replaced input map changes the overlap. A new output list or retargeted alias drops the old match. A containing project root and adjacent paths remain observable.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner invokes this direct classifier test. Authored identity observations and maps exercise the cache without starting a native watcher or compiler.
 */
export function test_project_input_compiler_output_overlap_is_reused(): void {
  const root = path.resolve("watch-output-overlap");
  const projectRoot = path.join(root, "source");
  const output = path.join(root, "generated");
  const outputs = new Map([[output, output]]);
  const outside = Array.from({ length: 1_000 }, (_, index) =>
    path.join(projectRoot, `compiler-${index}.ts`),
  );
  const declarations = outside.map((_, index) =>
    path.join(output, `plugin-${index}.json`),
  );
  const compilerInputs = new Map(outside.map((input) => [input, input]));
  const last = outside.at(-1)!;
  const cache: Parameters<
    typeof projectInputCompilerOutputContains
  >[0]["cache"] = new WeakMap();
  function observe(fold = false) {
    const inspected: string[] = [];
    const resolved: string[] = [];
    const aliases = new Map<string, string>();
    return {
      inspected,
      resolved,
      aliases,
      identities: {
        lexicalKey(file: string) {
          return fold ? file.toLowerCase() : file;
        },
        resolve(file: string) {
          resolved.push(file);
          const key = aliases.get(file) ?? file;
          return { key, path: key };
        },
        isWithin(parent: string, candidate: string): boolean {
          if (path.extname(candidate) === ".ts") inspected.push(candidate);
          return (
            candidate === parent || candidate.startsWith(parent + path.sep)
          );
        },
      },
    };
  }

  const mixed = path.join(output, "compiler.ts");
  compilerInputs.set(last, mixed);
  const overlap = observe();
  const contains = (
    observations: ReturnType<typeof observe>,
    location: string,
    overrides: Partial<
      Pick<
        Parameters<typeof projectInputCompilerOutputContains>[0],
        "projectRoot" | "compilerInputs" | "outputFiles"
      >
    > = {},
  ) =>
    projectInputCompilerOutputContains({
      compilerInputs,
      cache,
      identities: observations.identities,
      location,
      outputs,
      projectRoot,
      ...overrides,
    });
  for (const declaration of declarations)
    assert.equal(contains(overlap, declaration), false, declaration);
  assert.deepEqual(overlap.inspected, [...outside.slice(0, -1), mixed]);

  compilerInputs.set(last, last);
  const productOnly = observe();
  for (const declaration of declarations)
    assert.equal(contains(productOnly, declaration), true, declaration);
  assert.deepEqual(productOnly.inspected, outside);

  const excluded = observe();
  const adjacent = path.join(root, "generated-other", "input.json");
  assert.equal(contains(excluded, adjacent), false);
  assert.equal(
    contains(excluded, declarations[0]!, { projectRoot: output }),
    false,
  );
  assert.deepEqual(excluded.inspected, []);

  const exact = path.join(projectRoot, "generated.js");
  const alias = path.join(root, "link.js");
  const outputFiles = new Map([[exact, exact]]);
  const first = observe();
  first.aliases.set(alias, exact);
  const next = observe();
  assert.deepEqual(
    [
      contains(first, alias, { outputFiles }),
      contains(first, alias, { outputFiles }),
      contains(first, alias, { outputFiles: new Map() }),
      contains(next, alias, { outputFiles }),
      contains(next, declarations[0]!),
      contains(next, declarations[0]!, {
        compilerInputs: new Map([[last, mixed]]),
      }),
    ],
    [true, true, false, false, true, false],
  );
  for (const observation of [first, next])
    assert.equal(
      observation.resolved.filter((file) => file === exact).length,
      1,
    );

  const upper = path.join(projectRoot, "Generated.js");
  const folded = observe(true);
  for (const name of [exact, upper]) {
    const products = new Map([[exact.toLowerCase(), name]]);
    for (const spelling of [upper, exact])
      assert.equal(
        contains(folded, spelling, { outputFiles: products }),
        true,
        "registered output key lost its surviving spelling",
      );
  }
  assert.deepEqual(folded.resolved, []);
  assert.equal(contains(observe(), upper, { outputFiles }), false);
}
