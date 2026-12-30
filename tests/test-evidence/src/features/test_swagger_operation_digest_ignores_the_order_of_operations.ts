import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the digest of an operation does not depend on the operations before
 * it.
 *
 * A key beside a reference can reach the referenced schema again through
 * another schema. The loader shares resolved schemas between operations, so a
 * text that depends on what was resolved before moves when a document is only
 * reordered.
 *
 * 1. Write a schema reference with a key that reaches its target through `Wrap`.
 * 2. Load it before and after an operation that uses `Wrap` alone.
 * 3. Require the digest of the hand-written text for both operations in both
 *    orders.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored loadSwaggerOperations on real files. A resolver that leaves the reference inside `Wrap` as written, unless an earlier operation resolved `Wrap`, gives two digests.
 * @evidence contracts/testing.md#independent-expectations The expected digests are SHA-256 values of canonical text written in this test, with every schema written out.
 * @evidence contracts/testing.md#distinguishing-cases Both orders hold the same operations. The one that uses `Wrap` alone keeps its digest on either side, so only the key beside the reference can tell the orders apart.
 * @evidence contracts/testing.md#execution-ownership test-evidence discovers the matching src/features export. It imports the maintained loader, reads files below its own temporary folder and starts no process.
 */
export async function test_swagger_operation_digest_ignores_the_order_of_operations(): Promise<void> {
  const { loadSwaggerOperations } = (await import(
    new URL(
      "../../../../packages/evidence/src/internal/loadSwaggerOperations.ts",
      import.meta.url,
    ).href
  )) as {
    loadSwaggerOperations(request: {
      root: string;
      sources: string[];
    }): Promise<{
      documents: Array<{
        operations: Array<{ path: string; digest: string }>;
      }>;
      problems: Array<{ source: string; message: string }>;
    }>;
  };
  const refer = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const post = (schema: unknown) => ({
    post: {
      requestBody: { content: { "application/json": { schema } } },
      responses: { "200": { description: "OK" } },
    },
  });
  const digest = (schema: string): string =>
    createHash("sha256")
      .update(
        `{"operation":{"requestBody":{"content":{"application/json":{"schema":${schema}}}},"responses":{"200":{"description":"OK"}}},"security":[],"securitySchemes":{},"servers":[{"url":"/"}]}`,
      )
      .digest("hex");

  const paths = {
    "/beside": post({
      ...refer("Node"),
      properties: { again: refer("Wrap") },
    }),
    "/wrap": post(refer("Wrap")),
  };
  const wrap =
    '{"properties":{"node":{"description":"node","type":"object"}},"type":"object"}';
  const expected = {
    "/beside": digest(
      `{"description":"node","properties":{"again":${wrap}},"type":"object"}`,
    ),
    "/wrap": digest(wrap),
  };

  const root = TestProject.tmpdir("evidence-swagger-order-");
  const load = async (
    order: Array<keyof typeof paths>,
  ): Promise<Record<string, string>> => {
    const name = `${order.join("").replaceAll("/", "-")}.json`;
    fs.writeFileSync(
      path.join(root, name),
      JSON.stringify({
        openapi: "3.2.0",
        // A normalized document, whose keys beside a reference stay in place.
        "x-typia-emended-v12": true,
        info: { title: "Order", version: "1.0.0" },
        paths: Object.fromEntries(order.map((key) => [key, paths[key]])),
        components: {
          schemas: {
            Node: { type: "object", description: "node" },
            Wrap: { type: "object", properties: { node: refer("Node") } },
          },
        },
      }),
    );
    const { documents, problems } = await loadSwaggerOperations({
      root,
      sources: [name],
    });
    assert.deepEqual(problems, []);
    return Object.fromEntries(
      documents[0]!.operations.map((operation) => [
        operation.path,
        operation.digest,
      ]),
    );
  };

  try {
    assert.deepEqual(
      {
        first: await load(["/beside", "/wrap"]),
        last: await load(["/wrap", "/beside"]),
      },
      { first: expected, last: expected },
      "the order of the operations moved a digest",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
