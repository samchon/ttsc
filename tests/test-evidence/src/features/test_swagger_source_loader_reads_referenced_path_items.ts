import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
 * 3. Refer to an absent file, to nothing, to a scalar, to itself and to a whole
 *    document, and require a problem that names the path and the reference.
 * 4. Put the path items of one document into other files and behind a URL, and
 *    require the inline operations with one read of each file.
 *
 * @evidence contracts/testing.md#behavioral-verification loadSwaggerOperations reads real files. Every form gives exactly the operations of the inline document, and every reference without an answer refuses its document. A document outcome lists the files it read by name, its own included, with their digests.
 * @evidence contracts/testing.md#independent-expectations The inline document says what each form means under OpenAPI's reference object, and its own operations are named as literals. The messages are literals. A schema name means the schema of the file that writes it, as RFC 3986 resolves it.
 * @evidence contracts/testing.md#distinguishing-cases A component, another path, a chain and an own method that wins over the referred one are separate, in 3.0, 3.1 and 3.2. A specification extension under paths may hold any reference. Both files define the same names differently, in 2.0 too, and only the main one defines what an own method uses. One pointer in several files is no cycle until they name each other. A file that opens last or does not parse is listed with its digest. A failed URL leaves no digest, a missing file does, and a served document may not name a local file.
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
  // Nothing, a scalar, the path itself, a list, whole documents and foreign schemes.
  const references: Array<[string, RegExp]> = [
    ["#/components/pathItems/Missing", /$/u],
    ["#/info/title", /$/u],
    ["#/paths/~1orders", /$/u],
    ["#", /$/u],
    ["#/tags", /$/u],
    ["whole.json", /$/u],
    ["refused-0.json", /$/u],
    ["refused-0.json#/paths/~1missing", /$/u],
    [
      "ftp://example.com/orders.yaml",
      /: only local files and http: and https: URLs are supported$/u,
    ],
    ["./absent.yaml", /: ENOENT: .*absent\.yaml'$/u],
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
          tags: [{ name: "orders" }],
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

    fs.writeFileSync(
      path.join(root, "whole.json"),
      JSON.stringify({ swagger: "2.0", paths: {} }),
    );
    const { documents, problems } = await loadSwaggerOperations({
      root,
      sources: references.map(([reference], index) =>
        write(`refused-${index}.json`, "3.1.0", {
          "/orders": { $ref: reference },
        }),
      ),
    });
    assert.deepEqual(documents, []);
    assert.equal(problems.length, references.length);
    references.forEach(([reference, reason], index) => {
      const start = `OpenAPI path '/orders' refers to '${reference}', which names no path item`;
      const { message, digest } = problems[index]!;
      assert.ok(message.startsWith(start), message);
      assert.match(
        message.slice(start.length),
        new RegExp(`^${reason.source}`, "u"),
      );
      assert.notEqual(digest, "", reference);
    });
    const absent = path.join(root, "absent.yaml");
    assert.deepEqual(problems.at(-1)!.references, [
      { location: absent, digest: "" },
    ]);

    // The same operations inline, split into files, and behind a URL.
    const body = {
      parameters: [{ $ref: "#/components/parameters/Page" }],
      responses: {
        "200": {
          description: "Listed",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/Order" },
            },
          },
        },
      },
    };
    // Only the main document defines `Own`, for a method beside a reference.
    const own = {
      responses: {
        "200": {
          description: "Own",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/Own" },
            },
          },
        },
      },
    };
    const definitions = (type: string) => ({
      schemas: { Order: { type } },
      parameters: { Page: { name: type, in: "query", schema: { type } } },
    });
    const withOwn = (type: string) => ({
      ...definitions(type),
      schemas: { Order: { type }, Own: { type: "boolean" } },
    });
    // The same in 2.0, which keeps its definitions in three other places.
    const legacy = {
      get: {
        parameters: [{ $ref: "#/parameters/Page" }],
        responses: { "200": { $ref: "#/responses/Listed" } },
      },
    };
    const legacyOwn = {
      responses: {
        "200": { description: "Own", schema: { $ref: "#/definitions/Own" } },
      },
    };
    const legacyDefinitions = (type: string) => ({
      definitions: { Order: { type } },
      parameters: { Page: { name: type, in: "query", type } },
      responses: {
        Listed: { description: type, schema: { $ref: "#/definitions/Order" } },
      },
    });
    const legacyMain = (type: string, paths: object): string =>
      JSON.stringify({
        swagger: "2.0",
        info: { title: "Legacy", version: "1" },
        ...legacyDefinitions(type),
        definitions: { Order: { type }, Own: { type: "boolean" } },
        paths,
      });
    const main = (components: object, paths: object): string =>
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Split", version: "1" },
        servers: [{ url: "https://api.example.com" }],
        security: [{ key: [] }],
        components: {
          ...components,
          securitySchemes: { key: { type: "http", scheme: "basic" } },
        },
        paths,
      });
    const holder = JSON.stringify({
      components: {
        ...definitions("string"),
        securitySchemes: { key: { type: "http", scheme: "bearer" } },
      },
      items: { "a/b": { $ref: "#/item" } },
      item: { get: body },
    });
    const files: Record<string, string> = {
      "inline.json": main(withOwn("string"), {
        "/a": { get: body },
        "/b": { get: body, summary: "Own" },
        "/c": { get: body },
        "/d": { get: body, post: own, summary: "Hop" },
        "/e": { get: body },
      }),
      "split.json": main(withOwn("number"), {
        "/a": { $ref: "parts/my%20holder.json#/items/a~1b" },
        "/b": { $ref: "parts/hop.yaml#", summary: "Own" },
        "/c": { $ref: "./parts/../parts/my%20holder.json#/item" },
        "/d": { $ref: "parts/hop.yaml?v=1", post: own },
        "/e": { $ref: "parts/one.yaml#/item" },
      }),
      "parts/my holder.json": holder,
      "parts/hop.yaml": "$ref: my%20holder.json#/item\nsummary: Hop\n",
      // One pointer in three files is no cycle, and in two that name each other it is.
      "parts/one.yaml": "item: { $ref: two.yaml#/item }\n",
      "parts/two.yaml": "item: { $ref: my%20holder.json#/item }\n",
      "ring.json": main({}, { "/a": { $ref: "parts/ring.yaml#/item" } }),
      "parts/ring.yaml": "item: { $ref: knot.yaml#/item }\n",
      "parts/knot.yaml": "item: { $ref: ring.yaml#/item }\n",
      "late.json": main(definitions("number"), {
        "/a": { $ref: "parts/absent.yaml" },
        "/b": { $ref: "parts/my%20holder.json#/item" },
      }),
      "torn.json": main({}, { "/a": { $ref: "parts/torn.yaml" } }),
      "parts/torn.yaml": "get: {\n",
      "empty.json": main({}, { "/a": { $ref: "parts/empty.yaml" } }),
      "parts/empty.yaml": "",
      "legacy-inline.json": legacyMain("string", {
        "/a": { ...legacy, post: legacyOwn },
      }),
      "legacy-split.json": legacyMain("number", {
        "/a": { $ref: "parts/legacy.json#/item", post: legacyOwn },
      }),
      "parts/legacy.json": JSON.stringify({
        ...legacyDefinitions("string"),
        item: legacy,
      }),
      "back.json": main(definitions("string"), {
        "/a": { $ref: "parts/back.yaml" },
        "/b": { get: body },
      }),
      "parts/back.yaml": "$ref: ../back.json#/paths/~1b\n",
      "self.json": main(definitions("string"), {
        "/a": { $ref: "self.json#/paths/~1b" },
        "/b": { get: body },
      }),
      "served.json": main(definitions("number"), {
        "/a": { $ref: "https://user:pass@example.com/items.json?key=1#/item" },
      }),
    };
    fs.mkdirSync(path.join(root, "parts"));
    for (const [name, text] of Object.entries(files))
      fs.writeFileSync(path.join(root, name), text);
    // `slow` names a file that opens only after another one could not.
    const load = async (
      sources: string[],
      answers: Record<string, string>,
      slow?: string,
    ) => {
      const reads: string[] = [];
      let fail = (): void => {};
      const failed = new Promise<void>((resolve) => (fail = resolve));
      const result = await loadSwaggerOperations(
        { root, sources },
        {
          fetch: async (source: string) => {
            reads.push(source);
            const text = answers[source];
            if (text === undefined) throw new Error(`no answer from ${source}`);
            return new Response(text);
          },
          deadline: () => new AbortController().signal,
        },
        async (location: string, flags: "r") => {
          const name = path.relative(root, location).replaceAll("\\", "/");
          reads.push(name);
          if (name === slow) await failed;
          try {
            return await fs.promises.open(location, flags);
          } catch (error) {
            fail();
            throw error;
          }
        },
      );
      return { ...result, reads: reads.sort() };
    };
    const sha = (name: string): string =>
      createHash("sha256").update(files[name]!).digest("hex");
    const digestOf = (
      document: {
        operations: { method: string; path: string; digest: string }[];
      },
      name: string,
    ): string =>
      document.operations.find((value) => value.path === name)!.digest;

    const split = await load(
      ["inline.json", "split.json", "back.json", "self.json"],
      {},
    );
    assert.deepEqual(split.problems, []);
    const [inlined, parted, back, self] = split.documents;
    assert.deepEqual(parted!.operations, inlined!.operations);
    assert.equal(digestOf(back!, "/a"), digestOf(inlined!, "/a"));
    assert.equal(digestOf(self!, "/a"), digestOf(inlined!, "/a"));
    // One read of each file, however many path items and sources name it.
    assert.deepEqual(split.reads, [
      "back.json",
      "inline.json",
      "parts/back.yaml",
      "parts/hop.yaml",
      "parts/my holder.json",
      "parts/one.yaml",
      "parts/two.yaml",
      "self.json",
      "split.json",
    ]);
    const referred = (name: string) => ({
      location: path.join(root, name),
      digest: sha(name),
    });
    assert.equal(inlined!.references, undefined);
    assert.deepEqual(
      parted!.references,
      [
        "parts/hop.yaml",
        "parts/my holder.json",
        "parts/one.yaml",
        "parts/two.yaml",
      ].map(referred),
    );
    // A copy of either document names this same file, so its own bytes do not
    // decide what it means.
    assert.deepEqual(
      back!.references,
      ["back.json", "parts/back.yaml"].map(referred),
    );
    assert.deepEqual(self!.references, [referred("self.json")]);

    const legacies = await load(
      ["legacy-inline.json", "legacy-split.json"],
      {},
    );
    assert.deepEqual(legacies.problems, []);
    assert.equal(legacies.documents[0]!.operations.length, 2);
    assert.deepEqual(
      legacies.documents[1]!.operations,
      legacies.documents[0]!.operations,
    );

    const ring = await load(["ring.json"], {});
    assert.equal(
      ring.problems[0]!.message,
      "OpenAPI path '/a' refers to 'ring.yaml#/item', which names no path item",
    );

    // A refusal answers from memory only while each file it saw stays the same.
    const late = await load(["late.json"], {}, "parts/my holder.json");
    assert.deepEqual(late.problems[0]!.references, [
      { location: path.join(root, "parts", "absent.yaml"), digest: "" },
      referred("parts/my holder.json"),
    ]);
    const torn = await load(["torn.json"], {});
    assert.match(
      torn.problems[0]!.message,
      /^OpenAPI path '\/a' refers to 'parts\/torn\.yaml', which names no path item: /u,
    );
    assert.deepEqual(torn.problems[0]!.references, [
      referred("parts/torn.yaml"),
    ]);
    // An empty file parses to null, which has no properties to ask for.
    const empty = await load(["empty.json"], {});
    assert.equal(
      empty.problems[0]!.message,
      "OpenAPI path '/a' refers to 'parts/empty.yaml', which names no path item",
    );

    const address = "https://user:pass@example.com/items.json?key=1";
    const served = await load(["served.json"], { [address]: holder });
    assert.deepEqual(served.problems, []);
    assert.equal(
      digestOf(served.documents[0]!, "/a"),
      digestOf(inlined!, "/a"),
    );
    assert.deepEqual(served.documents[0]!.references, [
      { location: address, digest: "" },
    ]);
    assert.deepEqual(served.reads, [address, "served.json"]);

    const unanswered = await load(["served.json"], {});
    assert.equal(unanswered.problems[0]!.digest, "");
    assert.equal(
      unanswered.problems[0]!.message,
      "OpenAPI path '/a' refers to 'https://***@example.com/items.json?[redacted]', which names no path item: no answer from https://***@example.com/items.json?[redacted]",
    );

    // A served document reads beside itself, and never from this machine.
    const base = "https://example.com/api/main.json";
    const site = await load([base], {
      [base]: main(definitions("number"), {
        "/a": { $ref: "../items.json#/item" },
      }),
      "https://example.com/items.json": holder,
    });
    assert.equal(digestOf(site.documents[0]!, "/a"), digestOf(inlined!, "/a"));
    const local = await load([base], {
      [base]: main({}, { "/a": { $ref: "file:///etc/items.json" } }),
    });
    assert.match(local.problems[0]!.message, /only local files/u);
    assert.deepEqual(local.reads, [base]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
