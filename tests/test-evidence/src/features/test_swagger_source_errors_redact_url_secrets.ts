import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies source errors hide URL credentials without changing source identity.
 *
 * Remote errors, reflected status reasons and remote `$ref` failures inside
 * local OpenAPI documents must all scrub credentials, query tokens, fragments
 * and malformed authorities while keeping exact source identities.
 *
 * 1. Load credential-bearing, malformed, reflected-status and missing-local
 *    sources through an in-memory transport.
 * 2. Load local OpenAPI documents whose path-item `$ref` targets a secret remote
 *    URL and a malformed-authority remote URL.
 * 3. Fail the transport of a URL whose scheme has no slashes.
 * 4. Require original source identities, useful causes and no secret values.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored loadSwaggerOperations API with an injected in-memory transport over remote URLs and local files referencing secret remote URLs. Returned problem identities must remain byte-identical while displayed messages exclude passwords, query tokens, fragments and malformed authorities and retain host/path plus failure cause.
 * @evidence contracts/testing.md#independent-expectations Literal fake credentials and response status identify forbidden and required text independently of the sanitizer. The missing local pathname must remain visible; no expected message is produced by the implementation.
 * @evidence contracts/testing.md#distinguishing-cases Exercises userinfo/query/fragment together, malformed URL rejection, a scheme without slashes, repeated URLs, another URL with different secrets, local documents referencing remote URLs with valid or malformed authorities, and an adjacent local filesystem error.
 * @evidence contracts/testing.md#execution-ownership This direct test-evidence export calls the maintained loader in the same Node process with an in-memory transport and one temporary directory cleaned up in finally; no server, socket, install, build, compiler or sidecar is involved. Independent assertions and source outcomes are collected before the final AggregateError.
 */
export async function test_swagger_source_errors_redact_url_secrets(): Promise<void> {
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
      documents: Array<{ source: string }>;
      problems: Array<{ source: string; message: string; digest: string }>;
    }>;
  };
  const credential =
    "https://fixture-user:fixture-password@example.invalid/schema?token=fixture-token#fixture-fragment";
  const malformed =
    "https://fixture-user:fixture-password@bad%host/schema?token=fixture-token#fixture-fragment";
  const root = TestProject.tmpdir("evidence-url-error-presentation-");
  const local = "absent-fixture-token.json";
  const localRemoteRef = "local-remote-ref.json";
  const localMalformedRef = "local-malformed-ref.json";
  const localFtpRef = "local-ftp-ref.json";
  const localMalformedFtpRef = "local-malformed-ftp-ref.json";
  const ambiguous = [
    "https://fixture-user:fixture-password?oops@bad%host/schema?token=fixture-token#fixture-fragment",
    "https://fixture-user:fixture-password#oops@bad%host/schema?token=fixture-token",
  ];
  const other =
    "https://other-user:other-password@other.invalid/api?key=other-token#other-fragment";
  const reflected =
    "http://reflected.invalid/schema?token=fixture-token#fixture-fragment";
  const refSecretUrl =
    "https://ref-user:ref-password@ref.invalid/paths.yaml?key=ref-token#ref-frag";
  const refMalformedUrl =
    "https://ref-secret:ref-pass%ZZ/paths.yaml?key=ref-token";
  const refFtpSecretUrl =
    "ftp://ref-user:ref-password@ref.invalid/paths.yaml?key=ref-token#ref-frag";
  const refFtpMalformedUrl =
    "ftp://ref-secret:ref-pass%ZZ/paths.yaml?key=ref-token";
  const transport: ITransport = {
    deadline: () => new AbortController().signal,
    fetch: async (source) => {
      if (source === credential)
        throw new TypeError(
          `Request cannot be constructed from a URL that includes credentials: ${source}`,
        );
      if (source === reflected)
        return new Response(null, {
          status: 503,
          statusText: `Unavailable ${reflected} again ${reflected} other ${other}`,
        });
      if (source === refSecretUrl.split("#")[0])
        throw new Error(`refused ${refSecretUrl} and ${refMalformedUrl}`);
      throw new Error(`cannot reach ${source}`);
    },
  };
  const failures = new TestFailureLedger();
  const check = failures.row.bind(failures);
  try {
    await fs.writeFile(
      path.join(root, localRemoteRef),
      JSON.stringify({
        openapi: "3.1.0",
        paths: { "/orders": { $ref: refSecretUrl } },
      }),
    );
    await fs.writeFile(
      path.join(root, localMalformedRef),
      JSON.stringify({
        openapi: "3.1.0",
        paths: { "/orders": { $ref: refMalformedUrl } },
      }),
    );
    await fs.writeFile(
      path.join(root, localFtpRef),
      JSON.stringify({
        openapi: "3.1.0",
        paths: { "/orders": { $ref: refFtpSecretUrl } },
      }),
    );
    await fs.writeFile(
      path.join(root, localMalformedFtpRef),
      JSON.stringify({
        openapi: "3.1.0",
        paths: { "/orders": { $ref: refFtpMalformedUrl } },
      }),
    );
    const sources = [
      credential,
      malformed,
      ...ambiguous,
      reflected,
      local,
      localRemoteRef,
      localMalformedRef,
      localFtpRef,
      localMalformedFtpRef,
    ];
    const result = await loadSwaggerOperations({ root, sources }, transport);
    check("all problems keep source identity", () =>
      assert.deepEqual(
        result.problems.map((p) => p.source),
        sources,
      ),
    );
    check("no successful documents", () =>
      assert.deepEqual(result.documents, []),
    );
    // `http:host` is the URL `http://host/`, so this source reaches the
    // transport, and its text before the query has no authority to show.
    const unslashed =
      "http:fixture-user:fixture-password@example.invalid?next=://fixture-token";
    const refused = await loadSwaggerOperations(
      { root, sources: [unslashed] },
      transport,
    );
    check("scheme without slashes", () =>
      assert.deepEqual(refused.problems, [
        {
          source: unslashed,
          message: "cannot reach <redacted URL>",
          digest: "",
        },
      ]),
    );
    const secrets = [
      "fixture-user",
      "fixture-password",
      "fixture-token",
      "fixture-fragment",
      "other-user",
      "other-password",
      "other-token",
      "other-fragment",
      "ref-user",
      "ref-password",
      "ref-token",
      "ref-frag",
      "ref-secret",
      "ref-pass",
    ];
    for (const source of sources) {
      check(source === local ? "local error" : `redacted ${source}`, () => {
        const problem = result.problems.find((p) => p.source === source);
        assert.ok(problem);
        if (source === local) {
          assert.equal(problem.digest, "");
          assert.ok(problem.message.includes(local));
          assert.match(problem.message, /ENOENT/u);
        } else {
          for (const secret of secrets)
            assert.equal(
              problem.message.includes(secret),
              false,
              `${source} leaked ${secret}: ${problem.message}`,
            );
          if (source === credential) {
            assert.equal(problem.digest, "");
            assert.match(problem.message, /credentials/u);
            assert.ok(problem.message.includes("example.invalid/schema"));
          }
          if (source === reflected) {
            assert.equal(problem.digest, "");
            assert.match(problem.message, /HTTP 503 Unavailable/u);
            assert.ok(problem.message.includes("/schema"));
            assert.ok(problem.message.includes("other.invalid/api"));
          }
          if (source === localRemoteRef || source === localFtpRef) {
            assert.ok(problem.message.includes("ref.invalid/paths.yaml"));
          }
        }
      });
    }
  } catch (cause) {
    failures.add(cause);
  } finally {
    try {
      await fs.rm(root, { recursive: true, force: true });
    } catch (cause) {
      failures.add(new Error("temporary input cleanup", { cause }));
    }
  }
  failures.throwIfFailed("Swagger URL error redaction failed");
}
