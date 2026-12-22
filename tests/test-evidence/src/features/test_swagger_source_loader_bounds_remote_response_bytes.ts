import assert from "node:assert/strict";

/**
 * Verifies a remote Swagger source is bounded in bytes and in time.
 *
 * A URL source has no stat to admit it, so the limit applies to the bytes the
 * stream actually delivers. What is not read must be released: an open response
 * keeps the process of the bridge alive.
 *
 * 1. Answer with one OpenAPI document padded to exactly 16MiB, and with one byte
 *    more.
 * 2. Answer with an endless refusal, with no body, and after the deadline.
 * 3. Compare each document or problem, the bytes that were pulled, and whether the
 *    response was released.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored loadSwaggerOperations with a transport that answers in memory with real Response streams. The exact-limit document loads with its operation, and every other answer becomes a source problem of its URL.
 * @evidence contracts/testing.md#independent-expectations The 16777216 bytes and the 30 seconds are literals of the documented contract; operation identity is the authored path and method, and the empty digest follows the rule that a remote source has no content-cache digest.
 * @evidence contracts/testing.md#distinguishing-cases Exactly the limit is the accepting boundary and limit plus one the rejecting one, with identical content apart from trailing padding. A stream read to its end is not cancelled, while an oversized and a refused one are.
 * @evidence contracts/testing.md#execution-ownership The matching src/features export is discovered by test-evidence's runner. It imports the maintained loader and passes the transport as an argument, so no server listens and no request leaves the process.
 */
export async function test_swagger_source_loader_bounds_remote_response_bytes(): Promise<void> {
  interface ITransport {
    fetch(source: string, init: { signal: AbortSignal }): Promise<Response>;
    deadline(milliseconds: number): AbortSignal;
  }
  const { loadSwaggerOperations } = (await import(
    new URL(
      "../../../../packages/evidence/src/internal/loadSwaggerOperations.ts",
      import.meta.url,
    ).href
  )) as {
    loadSwaggerOperations(
      request: { root: string; sources: string[] },
      transport: ITransport,
    ): Promise<{
      documents: Array<{
        source: string;
        digest: string;
        operations: Array<{ method: string; path: string }>;
      }>;
      problems: Array<{ source: string; message: string; digest: string }>;
    }>;
  };
  const limit = 16 * 1024 * 1024;
  const document = Buffer.from(
    JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Remote bound", version: "1.0.0" },
      paths: {
        "/Members": { post: { responses: { "200": { description: "OK" } } } },
      },
    }),
  );
  const padding = Buffer.alloc(1024 * 1024, 32);
  const late = new AbortController();
  late.abort(new Error("the deadline passed"));

  const run = async (
    length: number,
    init: ResponseInit = {},
    signal: AbortSignal = new AbortController().signal,
  ) => {
    const source = "https://example.com/openapi.json";
    const deadlines: number[] = [];
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          if (pulled >= length) return controller.close();
          const chunk = (pulled === 0 ? document : padding).subarray(
            0,
            length - pulled,
          );
          pulled += chunk.length;
          controller.enqueue(chunk);
        },
        cancel: () => {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const result = await loadSwaggerOperations(
      { root: "/project", sources: [source] },
      {
        deadline: (milliseconds) => {
          deadlines.push(milliseconds);
          return signal;
        },
        fetch: async (location, options) => {
          assert.equal(location, source);
          assert.equal(options.signal, signal);
          options.signal.throwIfAborted();
          return new Response(length === 0 ? null : body, init);
        },
      },
    );
    assert.deepEqual(deadlines, [30_000]);
    for (const answer of [...result.documents, ...result.problems]) {
      assert.equal(answer.source, source);
      assert.equal(answer.digest, "");
    }
    return {
      operations: result.documents.map((value) =>
        value.operations.map(({ method, path }) => `${method} ${path}`),
      ),
      problems: result.problems.map((value) => value.message),
      pulled,
      cancelled,
    };
  };

  assert.deepEqual(await run(limit), {
    operations: [["POST /Members"]],
    problems: [],
    pulled: limit,
    cancelled: false,
  });
  assert.deepEqual(await run(limit + 1), {
    operations: [],
    problems: ["the Swagger document exceeds the 16777216 byte limit"],
    pulled: limit + 1,
    cancelled: true,
  });
  assert.deepEqual(await run(Infinity, { status: 503, statusText: "Busy" }), {
    operations: [],
    problems: ["HTTP 503 Busy"],
    pulled: 0,
    cancelled: true,
  });
  assert.deepEqual(
    (await run(0, { status: 404 })).problems,
    ["HTTP 404 response"],
  );
  assert.deepEqual((await run(limit, {}, late.signal)).problems, [
    "the deadline passed",
  ]);
  const empty = await run(0);
  assert.deepEqual(empty.operations, []);
  assert.equal(empty.problems.length, 1);
}
