import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies an operation digest covers schemas that refer to each other, and
 * settles each of them once.
 *
 * Written out, forty schemas that all refer to each other have more routes than
 * any process can walk, and a chain whose links each use the next one twice
 * doubles its text per link. Both shapes come from generated documents. Small
 * groups have a finite text, and reviews already hold its digest.
 *
 * 1. Compare the digest over two mutually recursive schemas with their written out
 *    text, for each spelling of the reference.
 * 2. Compare the digest over eight schemas that exceed the size with the text of
 *    their group.
 * 3. Load the forty schemas and the chain, and edit the schema farthest from the
 *    operation.
 * 4. Do the same with a ring of five thousand schemas.
 * 5. Require the edited digests to move and an unrelated operation to stay.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored loadSwaggerOperations on real files. A resolver that writes out every route never answers for the forty schemas, and one that stops at the reference misses the edit behind it.
 * @evidence contracts/testing.md#independent-expectations The expected digests are SHA-256 values of canonical text written in this test. The other comparisons follow from which schemas an operation reaches.
 * @evidence contracts/testing.md#distinguishing-cases The pair stays below the size and the eight schemas exceed it, so each form of the digest has a case. A percent-encoded reference names the same contract as a plain one. The dense group and the repeated chain grow for different reasons, the ring is nested deeper than a process can recurse, and the operation without a reference bounds what an edit may move.
 * @evidence contracts/testing.md#execution-ownership test-evidence discovers the matching src/features export. It imports the maintained loader, reads files below its own temporary folder and starts no process.
 */
export async function test_swagger_operation_digests_settle_recursive_and_repeated_components(): Promise<void> {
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
  const root = TestProject.tmpdir("evidence-swagger-recursion-");
  const ok = { "200": { description: "OK" } };
  const load = async (
    reference: string,
    schemas: Record<string, unknown>,
    version: Record<string, unknown> = { openapi: "3.1.0" },
  ): Promise<Record<string, string>> => {
    const name = "swagger.json";
    fs.writeFileSync(
      path.join(root, name),
      JSON.stringify({
        ...version,
        info: { title: "Recursion", version: "1.0.0" },
        paths: {
          "/other": { get: { responses: ok } },
          "/target": {
            post: {
              requestBody: {
                content: {
                  "application/json": { schema: { $ref: reference } },
                },
              },
              responses: ok,
            },
          },
        },
        components: { schemas },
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
  const refer = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const sha256 = (text: string): string =>
    createHash("sha256").update(text).digest("hex");

  try {
    const pair = {
      A: { type: "object", properties: { b: refer("B") } },
      B: { type: "object", properties: { a: refer("A") } },
    };
    const envelope = (schema: string, components = ""): string =>
      sha256(
        `{${components}"operation":{"requestBody":{"content":{"application/json":{"schema":${schema}}}},"responses":{"200":{"description":"OK"}}},"security":[],"securitySchemes":{},"servers":[{"url":"/"}]}`,
      );
    const written = envelope(
      '{"properties":{"b":{"properties":{"a":{"$ref":"#/components/schemas/A"}},"type":"object"}},"type":"object"}',
    );
    for (const reference of [
      "#/components/schemas/A",
      "#%2Fcomponents%2Fschemas%2FA",
    ])
      assert.equal(
        (await load(reference, pair))["/target"],
        written,
        "a small group keeps the digest of its written out text",
      );

    // Every schema refers to all eight, itself included. Their routes take
    // several million characters.
    const eight = Array.from({ length: 8 }, (_, index) => `S${index}`);
    const properties = eight
      .map((name) => `"${name}":{"$ref":"#/components/schemas/${name}"}`)
      .join(",");
    const members = eight
      .map(
        (name) =>
          `"/components/schemas/${name}":{"properties":{${properties}},"type":"object"}`,
      )
      .join(",");
    const group = sha256(`{"components":[],"members":{${members}}}`);
    assert.equal(
      (
        await load(
          "#/components/schemas/S0",
          Object.fromEntries(
            eight.map((name) => [
              name,
              {
                type: "object",
                properties: Object.fromEntries(
                  eight.map((other) => [other, refer(other)]),
                ),
              },
            ]),
          ),
        )
      )["/target"],
      envelope(
        '{"$ref":"#/components/schemas/S0"}',
        `"components":["${group}"],`,
      ),
      "schemas beyond the size are digested as one group",
    );

    const names = Array.from({ length: 40 }, (_, index) => `S${index}`);
    const dense = (last: string) =>
      Object.fromEntries(
        names.map((name, index) => [
          name,
          {
            type: "object",
            title: index === names.length - 1 ? last : name,
            properties: Object.fromEntries(
              names.map((other) => [other, refer(other)]),
            ),
          },
        ]),
      );
    const chain = (last: string) =>
      Object.fromEntries(
        names.map((name, index) => [
          name,
          index === names.length - 1
            ? { type: "string", title: last }
            : {
                type: "object",
                properties: {
                  left: refer(names[index + 1]!),
                  right: refer(names[index + 1]!),
                },
              },
        ]),
      );
    for (const schemas of [dense, chain]) {
      const before = await load("#/components/schemas/S0", schemas("before"));
      const after = await load("#/components/schemas/S0", schemas("after"));
      assert.notEqual(
        after["/target"],
        before["/target"],
        "an edit behind every other schema must move the operation",
      );
      assert.equal(after["/other"], before["/other"]);
    }

    // Each schema of the ring reaches every other one, nested. The document is
    // marked as converted, so the loader alone follows the references.
    const ring = (last: string) =>
      Object.fromEntries(
        Array.from({ length: 5_000 }, (_, index) => [
          `S${index}`,
          {
            type: "object",
            title: index === 4_999 ? last : "link",
            properties: { next: refer(`S${(index + 1) % 5_000}`) },
          },
        ]),
      );
    const marked = { openapi: "3.2.0", "x-typia-emended-v12": true };
    const start = "#/components/schemas/S0";
    const before = await load(start, ring("before"), marked);
    const after = await load(start, ring("after"), marked);
    assert.notEqual(after["/target"], before["/target"]);
    assert.equal(after["/other"], before["/other"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
