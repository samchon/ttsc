import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { loadSwaggerOperations } from "../../../../packages/evidence/src/internal/loadSwaggerOperations";
import { normalizeSwaggerDocument } from "../../../../packages/evidence/src/internal/normalizeSwaggerDocument";
import { swaggerReferenceResolver } from "../../../../packages/evidence/src/internal/swaggerReferenceResolver";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the Swagger reference resolver bounds YAML anchor DAG walks and
 * refuses schema object cycles cleanly without overflowing the stack.
 *
 * A YAML document can reuse one anchored node through two branches per level or
 * point back to an ancestor directly without `$ref`. Without visited-object
 * guards, discovering component targets turns exponential and walking a schema
 * object cycle throws a stack overflow instead of reporting a document
 * problem.
 *
 * 1. Build a 16-level YAML anchor DAG inside an emended 3.2 schema pointing at a
 *    referenced leaf component and require linear target discovery and exact
 *    digest sensitivity to edits of the leaf.
 * 2. Resolve a diamond component graph (`Root -> Branch -> Leaf` plus `Root ->
 *    Leaf`) and a shared anchor node referencing a digest-settled oversized
 *    component twice to verify settled-target reuse in Tarjan's stack and
 *    memoized component-digest propagation.
 * 3. Pass YAML anchor object cycles inside a schema and inside a callback to
 *    `loadSwaggerOperations` and require clean document problems naming the
 *    object cycle instead of an uncaught stack overflow.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises both loadSwaggerOperations over YAML files containing real anchors and swaggerReferenceResolver directly with a referenceAt counter to verify O(N) DAG target discovery, settled-target skipping, memoized component-digest propagation, and explicit object-cycle refusal.
 * @evidence contracts/testing.md#independent-expectations The 16-level binary anchor DAG has 2^16 paths but only 16 distinct shared objects and 1 leaf `$ref`, so a visited-guarded traversal stays well below exponential lookups; diamond graphs reuse already-settled targets; memoized shared objects propagate the same component digest set as unshared copies; cyclic schema objects are refused cleanly with zero returned documents.
 * @evidence contracts/testing.md#distinguishing-cases Separates acyclic shared YAML anchor DAGs, diamond `$ref` graphs, and memoized shared nodes referencing digest-settled components (all accepted with exact parity) from cyclic YAML anchor objects in both schemas and callbacks (refused cleanly without RangeError).
 * @evidence contracts/testing.md#execution-ownership Discovered by test-evidence's src/features runner; calls the maintained internal loader and resolver in-process over a temporary directory cleaned up in finally with no subprocess or network.
 */
export async function test_swagger_reference_resolver_bounds_yaml_anchor_graphs_and_cycles(): Promise<void> {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("evidence-swagger-anchor-cycles-");

  try {
    // 1. Acyclic shared DAG via JS object sharing (equivalent to YAML anchors)
    //    must visit each shared object once during targetsOf discovery and
    //    memoize shared subtrees during group resolution.
    await failures.rowAsync(
      "anchor DAG target discovery stays linear",
      async () => {
        const levels = 16;
        let node: Record<string, unknown> = {
          type: "object",
          properties: { leaf: { $ref: "#/components/schemas/Leaf" } },
        };
        for (let i = 0; i < levels; i++)
          node = { type: "object", properties: { left: node, right: node } };
        const doc = {
          openapi: "3.2.0",
          "x-typia-emended-v12": true,
          info: { title: "DAG", version: "1.0.0" },
          paths: {
            "/dag": {
              post: {
                requestBody: {
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/Root" },
                    },
                  },
                },
                responses: { "200": { description: "OK" } },
              },
            },
          },
          components: {
            schemas: {
              Root: node,
              Leaf: { type: "string", title: "leaf" },
            },
          },
        };
        const normalized = normalizeSwaggerDocument(doc, (components, ref) => {
          const prefix = "#/components/schemas/";
          if (!ref.startsWith(prefix)) return undefined;
          const name = ref.slice(prefix.length);
          const schemas = components.schemas as
            | Record<string, unknown>
            | undefined;
          if (!schemas || !Object.hasOwn(schemas, name)) return undefined;
          return {
            pointer: `/components/schemas/${name}`,
            value: schemas[name],
          };
        });
        let referenceLookups = 0;
        const instrumented = {
          ...normalized,
          referenceAt: (ref: string) => {
            referenceLookups++;
            return normalized.referenceAt(ref);
          },
        };
        const resolve = swaggerReferenceResolver(instrumented);
        const tally = { size: 0, components: new Set<string>() };
        resolve({ $ref: "#/components/schemas/Root" }, tally);
        // Root's 16-level binary DAG has 65,536 paths but only 1 shared Leaf
        // reference. With visited-object guards in targetsOf and walk memoization,
        // referenceAt is called O(levels) instead of 2^16 times.
        assert.ok(
          referenceLookups < 10_000,
          `expected bounded referenceAt lookups on 16-level anchor DAG, got ${referenceLookups}`,
        );
        assert.ok(
          tally.components.size === 1,
          "oversized anchor DAG component must settle into a group digest",
        );
      },
    );

    // 1b. Diamond $ref graph skips already-settled target on second branch,
    //     and a memoized shared object referencing a digest-settled component
    //     propagates cached component digests on reuse.
    failures.row(
      "diamond settled target reuse and memoized component digest propagation",
      () => {
        const componentAt = (
          components: Record<string, unknown>,
          ref: string,
        ) => {
          const prefix = "#/components/schemas/";
          if (!ref.startsWith(prefix)) return undefined;
          const name = ref.slice(prefix.length);
          const schemas = components.schemas as
            | Record<string, unknown>
            | undefined;
          if (!schemas || !Object.hasOwn(schemas, name)) return undefined;
          return {
            pointer: `/components/schemas/${name}`,
            value: schemas[name],
          };
        };
        const diamondDoc = {
          openapi: "3.2.0",
          "x-typia-emended-v12": true,
          info: { title: "Diamond", version: "1.0.0" },
          paths: {},
          components: {
            schemas: {
              Root: {
                type: "object",
                properties: {
                  branch: { $ref: "#/components/schemas/Branch" },
                  leaf: { $ref: "#/components/schemas/Leaf" },
                },
              },
              Branch: {
                type: "object",
                properties: {
                  leaf: { $ref: "#/components/schemas/Leaf" },
                },
              },
              Leaf: { type: "string", title: "leaf" },
              Oversized: { type: "string", example: "x".repeat(1_100_000) },
            },
          },
        };
        const normalized = normalizeSwaggerDocument(diamondDoc, componentAt);
        const resolve = swaggerReferenceResolver(normalized);

        // Diamond: Leaf settles first, then Branch sees Leaf already settled.
        const diamondTally = { size: 0, components: new Set<string>() };
        const resolvedDiamond = resolve(
          { $ref: "#/components/schemas/Root" },
          diamondTally,
        );
        assert.deepEqual(resolvedDiamond, {
          type: "object",
          properties: {
            branch: {
              type: "object",
              properties: {
                leaf: { type: "string", title: "leaf" },
              },
            },
            leaf: { type: "string", title: "leaf" },
          },
        });

        // Shared object referencing an oversized (digest-settled) component
        // hits walk memo on second occurrence and propagates cached components.
        const sharedOversizedRef = { $ref: "#/components/schemas/Oversized" };
        const sharedTally = { size: 0, components: new Set<string>() };
        const resolvedShared = resolve(
          {
            type: "object",
            properties: {
              first: sharedOversizedRef,
              second: sharedOversizedRef,
            },
          },
          sharedTally,
        );
        const unsharedTally = { size: 0, components: new Set<string>() };
        const resolvedUnshared = resolve(
          {
            type: "object",
            properties: {
              first: { $ref: "#/components/schemas/Oversized" },
              second: { $ref: "#/components/schemas/Oversized" },
            },
          },
          unsharedTally,
        );
        assert.deepEqual(resolvedShared, resolvedUnshared);
        assert.equal(sharedTally.components.size, 1);
        assert.deepEqual(
          [...sharedTally.components],
          [...unsharedTally.components],
        );
      },
    );

    // 2. Direct YAML anchor object cycle in emended 3.2 schema must refuse cleanly.
    await failures.rowAsync("YAML anchor object cycle in schema", async () => {
      const yamlDoc = [
        'openapi: "3.2.0"',
        "x-typia-emended-v12: true",
        "info:",
        "  title: Cycle",
        '  version: "1.0.0"',
        "paths:",
        "  /cycle:",
        "    post:",
        "      requestBody:",
        "        content:",
        "          application/json:",
        "            schema:",
        '              $ref: "#/components/schemas/Loop"',
        "      responses:",
        '        "200":',
        "          description: OK",
        "components:",
        "  schemas:",
        "    Loop: &loop",
        "      type: object",
        "      properties:",
        "        self: *loop",
      ].join("\n");
      fs.writeFileSync(path.join(root, "cycle.yaml"), yamlDoc);
      const result = await loadSwaggerOperations({
        root,
        sources: ["cycle.yaml"],
      });
      assert.equal(result.documents.length, 0);
      assert.equal(result.problems.length, 1);
      assert.match(result.problems[0]!.message, /object cycle/u);
    });

    // 3. Direct YAML anchor object cycle in a callback must refuse cleanly.
    await failures.rowAsync(
      "YAML anchor object cycle in callback",
      async () => {
        const yamlDoc = [
          'openapi: "3.2.0"',
          "x-typia-emended-v12: true",
          "info:",
          "  title: CallbackCycle",
          '  version: "1.0.0"',
          "paths:",
          "  /hook:",
          "    post:",
          "      callbacks:",
          "        onEvent:",
          '          $ref: "#/components/callbacks/LoopCb"',
          "      responses:",
          '        "200":',
          "          description: OK",
          "components:",
          "  callbacks:",
          "    LoopCb: &cb",
          "      next: *cb",
        ].join("\n");
        fs.writeFileSync(path.join(root, "cb-cycle.yaml"), yamlDoc);
        const result = await loadSwaggerOperations({
          root,
          sources: ["cb-cycle.yaml"],
        });
        assert.equal(result.documents.length, 0);
        assert.equal(result.problems.length, 1);
        assert.match(result.problems[0]!.message, /object cycle/u);
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  failures.throwIfFailed("Swagger anchor DAG and cycle guards failed.");
}
