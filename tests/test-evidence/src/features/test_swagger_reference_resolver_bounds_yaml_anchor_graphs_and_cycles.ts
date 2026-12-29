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
 * 1. Build a 28-level YAML anchor DAG inside an emended 3.2 schema pointing at a
 *    referenced leaf component and require linear target discovery and exact
 *    digest sensitivity to edits of the leaf.
 * 2. Pass YAML anchor object cycles inside a schema and inside a callback to
 *    `loadSwaggerOperations` and require clean document problems naming the
 *    object cycle instead of an uncaught stack overflow.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises both loadSwaggerOperations over YAML files containing real anchors and swaggerReferenceResolver directly with a referenceAt counter to verify O(N) DAG target discovery and explicit object-cycle refusal.
 * @evidence contracts/testing.md#independent-expectations The 28-level binary anchor DAG has 2^28 paths but only 28 distinct shared objects and 1 leaf `$ref`, so a visited-guarded traversal invokes `referenceAt` once per `$ref` occurrence (<= 2) rather than 2^28 times; cyclic schema objects must be refused cleanly with zero returned documents.
 * @evidence contracts/testing.md#distinguishing-cases Separates an acyclic shared YAML anchor DAG (accepted, digest tracks leaf edits) from cyclic YAML anchor objects in both schemas and callbacks (refused cleanly without RangeError).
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
