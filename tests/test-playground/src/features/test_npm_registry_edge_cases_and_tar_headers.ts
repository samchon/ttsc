import assert from "node:assert/strict";

import { installPlaygroundDependencies } from "../../../../packages/playground/src/npm/installPlaygroundDependencies";
import {
  downloadTarball,
  throwIfAborted,
  validateNpmByteLimit,
} from "../../../../packages/playground/src/npm/internal/npmRegistry";
import { createRegistry, installNpmFixture } from "../internal/npmFixture";
import { createTarball } from "../internal/tarball";

/**
 * Verifies edge cases of browser npm dependency installation and tar/stream
 * decoding: mounted-version conflicts, optional alias conflicts, mounted
 * optional 404 request preservation, USTAR prefix paths, malformed PAX headers,
 * `body: null` fallback downloads, and chunked stream overflow.
 *
 * 1. Trigger a late transitive range conflict against an already-mounted package
 *    version and confirm `mountedVersionConflict` fires.
 * 2. Encounter an optional npm-alias conflict against a mounted package and
 *    confirm it is skipped without overwriting the mounted identity.
 * 3. Resolve a mounted optional dependency whose registry packument returns 404
 *    and confirm its prior requests are preserved intact.
 * 4. Extract a tarball using the USTAR `prefix` header field and reject malformed
 *    PAX headers (missing space, zero length).
 * 5. Exercise `throwIfAborted` with `reason: undefined` and `downloadTarball` with
 *    `body: null` (within and over `maxBytes`) and chunked stream overflow.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs installPlaygroundDependencies, installNpmFixture, downloadTarball and throwIfAborted against deterministic synthetic registries, tarballs and streams.
 * @evidence contracts/testing.md#independent-expectations Conflict errors, preserved request arrays, extracted USTAR file keys and byte-limit errors derive directly from the installer and tar format contracts.
 * @evidence contracts/testing.md#distinguishing-cases Mounted late conflict, optional alias mismatch, optional 404 reuse, USTAR prefix vs malformed PAX, null-body vs chunked-stream overflow and undefined abort reason each cover one distinct branch.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test using synthetic tarballs and stubbed fetch/stream doubles with zero network or filesystem access.
 */
export const test_npm_registry_edge_cases_and_tar_headers =
  async (): Promise<void> => {
    // 1. Late transitive range conflict against an already-mounted version.
    {
      const registry = createRegistry({
        shared: {
          "1.0.0": {},
          "2.0.0": {},
        },
        consumer: {
          "1.0.0": { dependencies: { shared: "^2.0.0" } },
        },
      });
      await assert.rejects(
        () =>
          installPlaygroundDependencies(["shared", "consumer"], {
            fetch: async (url) => registry(url),
            installedDependencies: [
              {
                name: "shared",
                registryName: "shared",
                version: "1.0.0",
                requests: [
                  { optional: false, range: "^1.0.0", requester: "source" },
                ],
              },
            ],
          }),
        /shared@1\.0\.0/,
      );
    }

    // 2. Optional alias conflict against a mounted package is skipped silently.
    {
      const registry = createRegistry({
        app: {
          "1.0.0": {
            optionalDependencies: { shared: "npm:other-shared@^1.0.0" },
          },
        },
      });
      const result = await installPlaygroundDependencies(["app"], {
        fetch: async (url) => registry(url),
        installedDependencies: [
          {
            name: "shared",
            registryName: "real-shared",
            version: "1.0.0",
            requests: [
              { optional: false, range: "^1.0.0", requester: "source" },
            ],
          },
        ],
      });
      const shared = result.resolvedDependencies.find(
        (d) => d.name === "shared",
      );
      assert.equal(shared?.registryName, "real-shared");
    }

    // 3. Mounted optional dependency whose registry packument 404s preserves its prior requests.
    {
      const registry = createRegistry({
        app: {
          "1.0.0": {
            optionalDependencies: { ghost: "^2.0.0" },
          },
        },
      });
      const result = await installPlaygroundDependencies(["app"], {
        fetch: async (url) => registry(url),
        installedDependencies: [
          {
            name: "ghost",
            registryName: "ghost",
            version: "1.0.0",
            requests: [{ optional: true, range: "^1.0.0", requester: "prior" }],
          },
        ],
      });
      const ghost = result.resolvedDependencies.find((d) => d.name === "ghost");
      assert.deepEqual(ghost?.requests, [
        { optional: true, range: "^1.0.0", requester: "prior" },
      ]);
    }

    // 4. USTAR prefix header path and malformed PAX header rejections.
    {
      const prefixed = createTarball([
        {
          path: "package.json",
          prefix: "package",
          body: JSON.stringify({ name: "prefixed", version: "1.0.0" }),
        },
        {
          path: "index.d.ts",
          prefix: "package/sub",
          body: "export const ok = true;\n",
        },
      ]);
      const installed = await installNpmFixture({
        packageName: "prefixed",
        tarball: prefixed,
      });
      assert.equal(
        installed.compilerFiles["node_modules/prefixed/sub/index.d.ts"],
        "export const ok = true;\n",
      );

      // PAX record missing space delimiter.
      const missingSpacePax = createTarball([
        { path: "PaxHeader", type: "x", body: "12path=package/a.js\n" },
        { path: "package/a.js", body: "module.exports = 1;" },
      ]);
      await assert.rejects(
        () => installNpmFixture({ tarball: missingSpacePax }),
        /Invalid PAX header length/,
      );

      // PAX record with non-positive/zero length.
      const zeroLengthPax = createTarball([
        { path: "PaxHeader", type: "x", body: "0 path=package/a.js\n" },
        { path: "package/a.js", body: "module.exports = 1;" },
      ]);
      await assert.rejects(
        () => installNpmFixture({ tarball: zeroLengthPax }),
        /Invalid PAX header length/,
      );
    }

    // 5. throwIfAborted with undefined reason + downloadTarball null-body & chunk overflow.
    {
      const customAbortedSignal = {
        aborted: true,
        reason: undefined,
      } as unknown as AbortSignal;
      assert.throws(
        () => throwIfAborted(customAbortedSignal),
        (error: unknown) =>
          error instanceof DOMException && error.name === "AbortError",
      );

      const smallPayload = new Uint8Array([1, 2, 3, 4]).buffer;
      const nullBodyFetch = async () =>
        ({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: null,
          arrayBuffer: async () => smallPayload,
        }) as unknown as Response;

      const downloaded = await downloadTarball(
        nullBodyFetch,
        "https://tar.invalid/small.tgz",
        undefined,
        validateNpmByteLimit(16, "compressed"),
      );
      assert.equal(downloaded.byteLength, 4);

      await assert.rejects(
        () =>
          downloadTarball(
            nullBodyFetch,
            "https://tar.invalid/small.tgz",
            undefined,
            validateNpmByteLimit(2, "compressed"),
          ),
        /compressed byte limit/,
      );

      // Chunked stream exceeding maxBytes cancels the reader and throws.
      let cancelled = false;
      let pulls = 0;
      const streamFetch = async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls++;
              controller.enqueue(new Uint8Array([1, 2, 3]));
              if (pulls >= 3) controller.close();
            },
            cancel() {
              cancelled = true;
            },
          }),
        );
      await assert.rejects(
        () =>
          downloadTarball(
            streamFetch,
            "https://tar.invalid/chunked.tgz",
            undefined,
            validateNpmByteLimit(4, "compressed"),
          ),
        /compressed byte limit/,
      );
      assert.equal(cancelled, true);
    }
  };
