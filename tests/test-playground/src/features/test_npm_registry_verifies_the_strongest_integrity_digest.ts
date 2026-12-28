import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  createNpmFixtureTarball,
  installNpmFixture,
} from "../internal/npmFixture";

/**
 * Verifies npm SRI is checked before an archive is decompressed.
 *
 * The strongest supported algorithm controls the decision even when a weaker
 * digest matches. Changed bytes and malformed metadata must fail with package
 * context, while a correct SHA-512 digest installs normally.
 *
 * 1. Mix unsupported, weak mismatching, and strong matching digests.
 * 2. Reverse the strong/weak result, alter bytes, and give metadata that is empty,
 *    malformed, or without an algorithm that is supported.
 * 3. Assert only an authenticated strongest digest reaches extraction.
 *
 * @evidence contracts/testing.md#behavioral-verification installPlaygroundDependencies authenticates the strongest supported SRI digest before extraction, accepts correctSHA512 despite weaker mismatch and rejects wrong strong digest, changed bytes and malformed metadata; accepted file bytes must remain intact.
 * @evidence contracts/testing.md#independent-expectations Node crypto SHA256/SHA512 digests are independent of the WebCrypto verifier, while authored mismatch buffers and literal mounted module/declaration bytes pin rejection and meaningful successful publication.
 * @evidence contracts/testing.md#distinguishing-cases Unsupported-plus-weak-wrong/strong-right, weak-right/strong-wrong, one mutated archive byte, and an empty, an unsupported, a malformed, a badly encoded and a too short SRI retain distinct assertions with package/algorithm context.
 * @evidence contracts/testing.md#execution-ownership This entry owns all installNpmFixture calls and digest fixture helpers in the portable source batch; real crypto/decompression runs in process with injected fetch and no live registry or compiler host.
 */
export const test_npm_registry_verifies_the_strongest_integrity_digest =
  async () => {
    const tarball = createNpmFixtureTarball();
    const sha512 = digest(tarball, "sha512");
    const sha256 = digest(tarball, "sha256");
    const installed = await installNpmFixture({
      dist: {
        integrity: `futurehash-${wrongDigest(20)} sha256-${wrongDigest(32)} sha512-${sha512}`,
      },
      tarball,
    });
    assert.equal(installed.packages[0]?.name, "fixture");
    assert.equal(installed.packages[0]?.version, "1.0.0");
    assert.equal(
      installed.runtimeFiles["fixture/index.js"],
      "module.exports = true;\n",
    );
    assert.equal(
      installed.compilerFiles["node_modules/fixture/index.d.ts"],
      "export declare const value: true;\n",
    );
    assert.equal(
      installed.editorLibs["file:///node_modules/fixture/index.d.ts"],
      "export declare const value: true;\n",
    );

    await assert.rejects(
      installNpmFixture({
        dist: {
          integrity: `sha256-${sha256} sha512-${wrongDigest(64)}`,
        },
        tarball,
      }),
      /Failed to install fixture@1\.0\.0: tarball integrity mismatch \(sha512\)/,
    );

    const changed = tarball.slice(0);
    const changedBytes = new Uint8Array(changed);
    changedBytes[10] = changedBytes[10]! ^ 1;
    await assert.rejects(
      installNpmFixture({
        dist: { integrity: `sha512-${sha512}` },
        tarball: changed,
      }),
      /tarball integrity mismatch/,
    );
    for (const [integrity, message] of [
      [" ", /tarball integrity is empty/],
      ["sha512", /tarball integrity contains malformed metadata/],
      ["sha512-AAAAA", /tarball integrity contains malformed base64/],
      ["sha512-AAAA", /tarball integrity contains a malformed digest/],
      [
        `futurehash-${wrongDigest(20)}`,
        /tarball integrity has no supported digest algorithm/,
      ],
    ] as const)
      await assert.rejects(
        installNpmFixture({ dist: { integrity }, tarball }),
        message,
        integrity,
      );
  };

function digest(bytes: ArrayBuffer, algorithm: "sha256" | "sha512"): string {
  return crypto
    .createHash(algorithm)
    .update(new Uint8Array(bytes))
    .digest("base64");
}

function wrongDigest(bytes: number): string {
  return Buffer.alloc(bytes, 0xa5).toString("base64");
}
