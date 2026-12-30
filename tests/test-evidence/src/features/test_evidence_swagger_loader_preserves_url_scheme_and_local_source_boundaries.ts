import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies Swagger URL scheme case and local source identity through the
 * loader's transport and filesystem boundaries.
 *
 * Native configuration preserves the author's URL spelling. The Node bridge
 * must fetch that spelling without mistaking a case variant for a file, while
 * local paths retain their bytes, root and content-cache digest.
 *
 * 1. Supply an in-memory transport and local document across source spellings.
 * 2. Check remote identities, fetch deduplication, local byte digests and
 *    independently authored operations.
 * 3. Exercise malformed, unsupported, HTTP 503, transport failure and missing-file
 *    failures and recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored loadSwaggerOperations API with an injected in-memory transport across lower, upper and mixed HTTP/HTTPS schemes; checks literal POST:/Members, exact source spelling, single deduplicated fetch per canonical URL, empty remote digest, independent local SHA256, HTTP 503 then recovery and transport rejection. Local relative, ancestor and native absolute paths remain readable while file/FTP URLs, malformed URLs, directories, missing files and invalid YAML remain problems.
 * @evidence contracts/testing.md#independent-expectations Literal operation/path and requested URLs derive from the authored OpenAPI document; local SHA256 covers the authored raw bytes independently of loader output. Scheme equivalence follows URL protocol semantics, while unchanged source identity and error ownership are checked directly. This case exercises source API boundaries without opening sockets or installing consumers.
 * @evidence contracts/testing.md#distinguishing-cases Three HTTP scheme spellings share one canonical URL and trigger one fetch with case-sensitive path/query bytes; HTTPS spellings reach the transport with their https scheme and propagate rejection without downgrade or caching. Local aliases contrast with unsupported protocols, malformed URLs, directories, missing files and invalid YAML; repaired bytes and a recovered HTTP response succeed after failures.
 * @evidence contracts/testing.md#execution-ownership The matching features export is discovered by test-evidence src/index.ts and selected by tests/test-evidence/evidence.config.json. It imports the owning source API and passes an in-memory transport over one temporary directory removed in finally, with no server, socket, consumer install, Go build or compiler host.
 */
export async function test_evidence_swagger_loader_preserves_url_scheme_and_local_source_boundaries(): Promise<void> {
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
      request: {
        root: string;
        sources: string[];
      },
      transport: ITransport,
    ): Promise<{
      documents: Array<{
        source: string;
        digest: string;
        operations: Array<{ method: string; path: string }>;
      }>;
      problems: Array<{ source: string; digest: string; message: string }>;
    }>;
  };
  const failures = new TestFailureLedger();
  const check = failures.capture.bind(failures);
  const root = TestProject.tmpdir("evidence-swagger-source-");
  const project = path.join(root, "project");
  const bytes =
    JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Source boundaries", version: "1.0.0" },
      paths: {
        "/Members": { post: { responses: { "200": { description: "OK" } } } },
      },
    }) + "\n";
  const local = path.join(project, "Contract.JSON");
  const outside = path.join(root, "Contract.JSON");
  const requested: string[] = [];
  let status = 200;
  let failure: Error | undefined;
  const transport: ITransport = {
    deadline: () => new AbortController().signal,
    fetch: async (source) => {
      requested.push(source);
      if (failure !== undefined) throw failure;
      if (new URL(source).protocol === "https:")
        throw new TypeError("fetch failed");
      return new Response(status === 200 ? bytes : "unavailable", {
        status,
        statusText: status === 200 ? "OK" : "Service Unavailable",
        headers: { "content-type": "application/json" },
      });
    },
  };
  const inspect = async (
    sources: string[],
    expected: "remote" | "local" | "problem",
  ) => {
    const result = await loadSwaggerOperations(
      { root: project, sources },
      transport,
    );
    for (const source of sources) {
      const document = result.documents.find(
        (value) => value.source === source,
      );
      const problem = result.problems.find((value) => value.source === source);
      check(() =>
        assert.equal(
          (document ? 1 : 0) + (problem ? 1 : 0),
          1,
          "Each original source must retain one attributed result: " + source,
        ),
      );
      if (expected === "problem") {
        check(() =>
          assert.ok(
            problem && problem.message.length !== 0,
            "This source must fail: " + source,
          ),
        );
      } else {
        check(() =>
          assert.ok(
            document,
            "This source must load: " + source + "; " + problem?.message,
          ),
        );
        if (document) {
          check(() =>
            assert.deepEqual(
              document.operations.map((value) => [value.method, value.path]),
              [["POST", "/Members"]],
            ),
          );
          check(() =>
            assert.equal(
              document.digest,
              expected === "remote"
                ? ""
                : createHash("sha256").update(bytes).digest("hex"),
            ),
          );
        }
      }
    }
    return result;
  };
  try {
    fs.mkdirSync(project);
    fs.writeFileSync(local, bytes);
    fs.writeFileSync(outside, bytes);
    const suffix = "://example.invalid/OpenAPI.JSON?Revision=1";
    await inspect(
      ["http", "HTTP", "hTtP"].map((scheme) => scheme + suffix),
      "remote",
    );
    check(() =>
      assert.deepEqual(
        requested,
        ["http" + suffix],
        "All scheme spellings name one document, which is fetched once with its path and query unchanged.",
      ),
    );
    await inspect(["Contract.JSON", "../Contract.JSON", local], "local");
    const fetchesBeforeRefused = requested.length;
    const refused = await inspect(
      [
        pathToFileURL(local).href,
        "ftp://example.invalid/document.json",
        "HTTP://[",
        "missing.json",
        ".",
      ],
      "problem",
    );
    check(() =>
      assert.equal(
        requested.length,
        fetchesBeforeRefused,
        "Unsupported protocols, malformed URLs and local failures must not reach transport.",
      ),
    );
    for (const source of [
      pathToFileURL(local).href,
      "ftp://example.invalid/document.json",
    ]) {
      check(() =>
        assert.ok(
          refused.problems
            .find((value) => value.source === source)
            ?.message.includes("only http: and https:"),
        ),
      );
    }
    fs.writeFileSync(local, "not: [valid JSON or YAML");
    const invalid = await inspect(["Contract.JSON"], "problem");
    check(() =>
      assert.equal(
        invalid.problems[0]?.digest,
        createHash("sha256").update("not: [valid JSON or YAML").digest("hex"),
        "A parse failure must retain the identity of successfully read local bytes.",
      ),
    );
    fs.writeFileSync(local, bytes);
    await inspect(["Contract.JSON"], "local");
    status = 503;
    const unavailable = await inspect(["hTtP" + suffix], "problem");
    check(() =>
      assert.ok(unavailable.problems[0]?.message.startsWith("HTTP 503")),
    );
    check(() => assert.equal(unavailable.problems[0]?.digest, ""));
    status = 200;
    await inspect(["hTtP" + suffix], "remote");
    const fetchesBeforeTls = requested.length;
    const tls = await inspect(
      ["https", "HTTPS", "hTtPs"].map((scheme) => scheme + suffix),
      "problem",
    );
    check(() =>
      assert.deepEqual(
        requested.slice(fetchesBeforeTls),
        ["https" + suffix],
        "HTTPS scheme variants deduplicate to one https transport request without downgrading to http.",
      ),
    );
    for (const problem of tls.problems) {
      check(() =>
        assert.equal(
          problem.message,
          "fetch failed",
          "HTTPS transport rejection must remain attributed to each original spelling.",
        ),
      );
      check(() => assert.equal(problem.digest, ""));
    }
    failure = new TypeError("socket ended");
    const ended = await inspect(["HTTP" + suffix], "problem");
    check(() =>
      assert.equal(
        ended.problems[0]?.message,
        "socket ended",
        "A transport failure must remain attributed to its original URL.",
      ),
    );
  } catch (error) {
    failures.add(error);
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true });
      check(() => assert.equal(fs.existsSync(root), false));
    } catch (error) {
      failures.add(error);
    }
  }
  failures.throwIfFailed("Swagger source boundaries and cleanup failed.");
}
