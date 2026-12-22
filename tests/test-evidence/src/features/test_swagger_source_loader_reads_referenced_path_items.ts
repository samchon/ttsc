import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a path item that is a reference contributes the operations it names.
 *
 * The version converter keeps such a path item as written, and it holds no
 * method. Its operations would be missing without a word, and a missing
 * operation owes no coverage.
 *
 * 1. Write one document inline and once in every form of reference it can hold.
 * 2. Require the operations and digests of the inline document from each.
 * 3. Refer to another document, to nothing, to a scalar and to itself, and require
 *    a problem that names the path and the reference.
 *
 * @evidence contracts/testing.md#behavioral-verification loadSwaggerOperations reads real files. Every form gives exactly the operations of the inline document, and every reference without an answer refuses its document.
 * @evidence contracts/testing.md#independent-expectations The inline document says what each form means under OpenAPI's reference object, and its own operations are named as literals. The messages are literals.
 * @evidence contracts/testing.md#distinguishing-cases A component, another path, a chain and an own method that wins over the referred one are separate, in 3.0, 3.1 and 3.2. A specification extension under paths may hold any reference.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls the maintained loader in its own process over one temporary directory. No consumer, native build or child process takes part.
 */
export async function test_swagger_source_loader_reads_referenced_path_items(): Promise<void> {
  const { loadSwaggerOperations } = await import(
    new URL(
      "../../../../packages/evidence/src/internal/loadSwaggerOperations.ts",
      import.meta.url,
    ).href
  );
  const operation = (description: string) => ({
    responses: { "200": { description } },
  });
  const orders = { get: operation("List"), post: operation("Create") };
  const component = { $ref: "#/components/pathItems/Orders" };
  const inline = { "/orders": orders, "/other": orders };
  const forms: Record<string, Record<string, unknown>> = {
    inline,
    component: { "/orders": component, "/other": component },
    path: { "/orders": orders, "/other": { $ref: "#/paths/~1orders" } },
    chain: { "/orders": { $ref: "#/paths/~1other" }, "/other": component },
    override: {
      "/orders": { $ref: "#/components/pathItems/Stale", get: orders.get },
      "/other": orders,
    },
    extension: { ...inline, "x-origin": { $ref: "./origin.yaml" } },
  };
  // Another document, nothing, a scalar and the path itself.
  const references = [
    "./orders.yaml",
    "#/components/pathItems/Missing",
    "#/info/title",
    "#/paths/~1orders",
  ];

  const root = TestProject.tmpdir("swagger-path-items-");
  try {
    const write = (
      name: string,
      openapi: string,
      paths: Record<string, unknown>,
    ): string => {
      fs.writeFileSync(
        path.join(root, name),
        JSON.stringify({
          openapi,
          info: { title: "Path items", version: "1" },
          paths,
          components: {
            pathItems: {
              Orders: orders,
              Stale: { ...orders, get: operation("Stale") },
            },
          },
        }),
      );
      return name;
    };
    for (const version of ["3.0.3", "3.1.0", "3.2.0"]) {
      const names = Object.keys(forms);
      const { documents, problems } = await loadSwaggerOperations({
        root,
        sources: names.map((name) =>
          write(`${version}-${name}.json`, version, forms[name]!),
        ),
      });
      assert.deepEqual(problems, [], version);
      const expected = documents[0]!.operations;
      assert.deepEqual(
        expected.map(
          (value: { method: string; path: string }) =>
            `${value.method}:${value.path}`,
        ),
        ["GET:/orders", "GET:/other", "POST:/orders", "POST:/other"],
      );
      names.forEach((name, index) =>
        assert.deepEqual(
          documents[index]!.operations,
          expected,
          `${version} ${name}`,
        ),
      );
    }

    const { documents, problems } = await loadSwaggerOperations({
      root,
      sources: references.map((reference, index) =>
        write(`refused-${index}.json`, "3.1.0", {
          "/orders": { $ref: reference },
        }),
      ),
    });
    assert.deepEqual(documents, []);
    assert.deepEqual(
      problems.map((problem: { message: string }) => problem.message),
      references.map(
        (reference) =>
          `OpenAPI path '/orders' refers to '${reference}', which names no path item of this document`,
      ),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
