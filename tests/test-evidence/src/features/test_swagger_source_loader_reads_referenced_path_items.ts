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
 * @evidence contracts/testing.md#behavioral-verification loadSwaggerOperations reads real files. Every form gives exactly the operations of the inline document, and every reference without an answer refuses its document. A document outcome lists the other files it was read from with their digests.
 * @evidence contracts/testing.md#independent-expectations The inline document says what each form means under OpenAPI's reference object, and its own operations are named as literals. The messages are literals. A schema name means the schema of the file that writes it, as RFC 3986 resolves it.
 * @evidence contracts/testing.md#distinguishing-cases A component, another path, a chain and an own method that wins over the referred one are separate, in 3.0, 3.1 and 3.2. A specification extension under paths may hold any reference. Both files define the same schema name differently. A failed URL leaves no digest, a missing file does, and a served document may not name a local file.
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
  // Nothing, a scalar, the path itself, whole documents and foreign schemes.
  const references: Array<[string, RegExp]> = [
    ["#/components/pathItems/Missing", /$/u],
    ["#/info/title", /$/u],
    ["#/paths/~1orders", /$/u],
    ["#", /$/u],
    ["refused-0.json", /$/u],
    ["refused-0.json#/paths/~1missing", /$/u],
    ["ftp://example.com/orders.yaml", /: only local files and http: and https: URLs are supported$/u],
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
      assert.match(message.slice(start.length), new RegExp(`^${reason.source}`, "u"));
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
    const definitions = (type: string) => ({
      schemas: { Order: { type } },
      parameters: { Page: { name: type, in: "query", schema: { type } } },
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
      "inline.json": main(definitions("string"), {
        "/a": { get: body },
        "/b": { get: body, summary: "Own" },
        "/c": { get: body },
      }),
      "split.json": main(definitions("number"), {
        "/a": { $ref: "parts/my%20holder.json#/items/a~1b" },
        "/b": { $ref: "parts/hop.yaml", summary: "Own" },
        "/c": { $ref: "./parts/../parts/my%20holder.json#/item" },
      }),
      "parts/my holder.json": holder,
      "parts/hop.yaml": "$ref: my%20holder.json#/item\nsummary: Hop\n",
      "back.json": main(definitions("string"), {
        "/a": { $ref: "parts/back.yaml" },
        "/b": { get: body },
      }),
      "parts/back.yaml": "$ref: ../back.json#/paths/~1b\n",
      "served.json": main(definitions("number"), {
        "/a": { $ref: "https://user:pass@example.com/items.json?key=1#/item" },
      }),
    };
    fs.mkdirSync(path.join(root, "parts"));
    for (const [name, text] of Object.entries(files))
      fs.writeFileSync(path.join(root, name), text);
    const load = async (sources: string[], answers: Record<string, string>) => {
      const reads: string[] = [];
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
        (location: string, flags: "r") => {
          reads.push(path.relative(root, location).replaceAll("\\", "/"));
          return fs.promises.open(location, flags);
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
    ): string => document.operations.find((value) => value.path === name)!.digest;

    const split = await load(["inline.json", "split.json", "back.json"], {});
    assert.deepEqual(split.problems, []);
    const [inlined, parted, back] = split.documents;
    assert.deepEqual(parted!.operations, inlined!.operations);
    assert.equal(digestOf(back!, "/a"), digestOf(inlined!, "/a"));
    // One read of each file, however many path items and sources name it.
    assert.deepEqual(split.reads, [
      "back.json",
      "inline.json",
      "parts/back.yaml",
      "parts/hop.yaml",
      "parts/my holder.json",
      "split.json",
    ]);
    assert.equal(inlined!.references, undefined);
    assert.deepEqual(parted!.references, [
      {
        location: path.join(root, "parts", "hop.yaml"),
        digest: sha("parts/hop.yaml"),
      },
      {
        location: path.join(root, "parts", "my holder.json"),
        digest: sha("parts/my holder.json"),
      },
    ]);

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
