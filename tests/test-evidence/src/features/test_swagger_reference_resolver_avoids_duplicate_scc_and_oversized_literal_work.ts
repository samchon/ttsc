import assert from "node:assert/strict";

import { normalizeSwaggerDocument } from "../../../../packages/evidence/src/internal/normalizeSwaggerDocument";
import { swaggerReferenceResolver } from "../../../../packages/evidence/src/internal/swaggerReferenceResolver";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";

/**
 * Verifies the Swagger reference resolver avoids duplicate SCC walks and aborts
 * oversized literal copies at the inline size budget.
 *
 * When a strongly connected component exceeds the inline size limit, computing
 * its named member map once during sizing and discarding it forces a second
 * full SCC traversal immediately afterwards. Likewise, copying a multi-megabyte
 * literal payload inside a budgeted expansion without checking the budget does
 * wasted allocation work only to throw the copy away.
 *
 * 1. Settle a ring SCC of N=500 and 2N=1000 schemas with an instrumented
 *    `referenceAt` counter and require at most `2*N + 2` lookups (1 discovery +
 *    1 named walk, never 2 named walks).
 * 2. Settle a single component carrying a 20,000-element oversized `example` array
 *    with element-access getters and require budgeted `writeOut` to abort at
 *    `MAX_INLINE_SIZE` rather than cloning all elements twice.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls normalizeSwaggerDocument and swaggerReferenceResolver directly with counting wrappers on `referenceAt` and array element getters, asserting deterministic upper bounds on traversal work and settled group digests.
 * @evidence contracts/testing.md#independent-expectations A ring of N schemas has N `$ref` edges: 1 lookup per edge in Tarjan target discovery plus 1 lookup per edge in `nameEachOther` equals `2*N + 1` (plus root lookup); a second `nameEachOther` pass would hit `3*N + 1`. An array of 20,000 hundred-character strings totals 2,000,000 chars (> 1,048,576), so budgeted abort + single unbudgeted fallback reads ~30,500 elements rather than 40,000.
 * @evidence contracts/testing.md#distinguishing-cases Checks both N=500 and 2N=1000 rings to prove linear scaling without duplicate SCC walks, and separates an oversized literal inside a component from normal inlined components.
 * @evidence contracts/testing.md#execution-ownership Discovered by test-evidence's src/features runner; executes pure in-memory resolver calls with no filesystem, network, or subprocesses.
 */
export async function test_swagger_reference_resolver_avoids_duplicate_scc_and_oversized_literal_work(): Promise<void> {
  const failures = new TestFailureLedger();

  const componentAt = (components: Record<string, unknown>, ref: string) => {
    const prefix = "#/components/schemas/";
    if (!ref.startsWith(prefix)) return undefined;
    const name = ref.slice(prefix.length);
    const schemas = components.schemas as Record<string, unknown> | undefined;
    if (!schemas || !Object.hasOwn(schemas, name)) return undefined;
    return { pointer: `/components/schemas/${name}`, value: schemas[name] };
  };

  for (const size of [500, 1000]) {
    failures.row(`oversized ring SCC N=${size} runs nameEachOther once`, () => {
      const schemas = Object.fromEntries(
        Array.from({ length: size }, (_, index) => [
          `S${index}`,
          {
            type: "object",
            properties: {
              next: { $ref: `#/components/schemas/S${(index + 1) % size}` },
            },
          },
        ]),
      );
      const doc = {
        openapi: "3.2.0",
        "x-typia-emended-v12": true,
        info: { title: "Ring", version: "1.0.0" },
        paths: {},
        components: { schemas },
      };
      const normalized = normalizeSwaggerDocument(doc, componentAt);
      let referenceLookups = 0;
      const resolve = swaggerReferenceResolver({
        ...normalized,
        referenceAt: (ref) => {
          referenceLookups++;
          return normalized.referenceAt(ref);
        },
      });
      const tally = { size: 0, components: new Set<string>() };
      resolve({ $ref: "#/components/schemas/S0" }, tally);
      assert.equal(tally.components.size, 1);
      // Root lookup (1) + targetsOf (size) + single nameEachOther (size) = 2*size + 1.
      assert.ok(
        referenceLookups <= 2 * size + 2,
        `N=${size}: expected <= ${2 * size + 2} referenceAt lookups (single nameEachOther pass), got ${referenceLookups}`,
      );
    });
  }

  failures.row(
    "oversized literal aborts at inline budget during writeOut",
    () => {
      const count = 20_000;
      const payload = "x".repeat(100);
      let elementReads = 0;
      const backing = Array.from({ length: count }, () => payload);
      const tracked = new Proxy(backing, {
        get(target, property, receiver) {
          if (typeof property === "string" && /^\d+$/u.test(property))
            elementReads++;
          return Reflect.get(target, property, receiver);
        },
      });
      const doc = {
        openapi: "3.2.0",
        "x-typia-emended-v12": true,
        info: { title: "LiteralBudget", version: "1.0.0" },
        paths: {},
        components: {
          schemas: {
            Big: { type: "string", example: tracked },
          },
        },
      };
      const normalized = normalizeSwaggerDocument(doc, componentAt);
      const resolve = swaggerReferenceResolver(normalized);
      // Reset after normalizeSwaggerDocument's literal-position visitor.
      elementReads = 0;
      const tally = { size: 0, components: new Set<string>() };
      resolve({ $ref: "#/components/schemas/Big" }, tally);
      assert.equal(tally.components.size, 1);
      // writeOut should abort around 10,486 elements (1 MiB / 100 chars), then
      // unbudgeted nameEachOther reads 20,000 once -> ~30,486 (< 33,000).
      // Unbudgeted literalValue reads all 20,000 twice -> 40,000.
      assert.ok(
        elementReads < 33_000,
        `expected budgeted early abort (< 33000 element reads), got ${elementReads}`,
      );
    },
  );

  failures.throwIfFailed("Swagger resolver work-count guards failed.");
}
