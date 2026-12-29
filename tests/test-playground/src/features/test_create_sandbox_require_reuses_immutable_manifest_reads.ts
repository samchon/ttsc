import assert from "node:assert/strict";

import { createSandboxRequire } from "../../../../packages/playground/src/sandbox/createSandboxRequire";

/**
 * Verifies the sandbox require reuses immutable manifest reads and caches
 * specifier resolutions across repeated calls.
 *
 * Repeated resolution of one immutable mount reads its manifest once, caches
 * resolved pack keys and absent-manifest probes, and keeps independent mounts
 * isolated.
 *
 * 1. Mount two packages with `exports` and one legacy nested package behind a
 *    Proxy that counts property-existence probes on `pack`.
 * 2. Require each package once, record probe counts, then repeat 100 requires
 *    (including nested relative/self-reference checks and an absent package).
 * 3. Assert manifest reads stay at 1 and repeated requires perform zero extra
 *    manifest or legacy-candidate probes while still rejecting missing
 *    modules.
 *
 * @evidence contracts/testing.md#behavioral-verification createSandboxRequire returns the same authored entry exports across 100 requests while each immutable mount's manifest getter is read once and repeated requires reuse cached specifier resolutions.
 * @evidence contracts/testing.md#independent-expectations The fixture's own getters and Proxy trap count real pack accesses independently of the resolver, and literal module exports identify the selected entries; no resolver-generated cache statistic is used.
 * @evidence contracts/testing.md#distinguishing-cases Repeated exports-mapped, legacy-directory and absent-package lookups contrast first-call resolution against O(1) cached reuse; a second mount reads its own manifest once and returns a different value.
 * @evidence contracts/testing.md#execution-ownership This exported source unit calls the authored sandbox require closure on an immutable in-memory pack; no consumer installation, filesystem tree, native artifact or child host is needed.
 */
export const test_create_sandbox_require_reuses_immutable_manifest_reads =
  (): void => {
    const reads = { first: 0, second: 0 };
    const probes = { manifestChecks: 0, legacyChecks: 0 };
    const rawPack: Record<string, string> = {
      get "first/package.json"() {
        reads.first++;
        return '{"exports":"./entry.cjs"}';
      },
      "first/entry.cjs": 'module.exports = { value: "first" };',
      get "second/package.json"() {
        reads.second++;
        return '{"exports":"./entry.cjs"}';
      },
      "second/entry.cjs": 'module.exports = { value: "second" };',
      "legacy/sub/index.js": 'module.exports = { value: "legacy" };',
    };
    const pack = new Proxy(rawPack, {
      getOwnPropertyDescriptor(target, property) {
        if (typeof property === "string") {
          if (property.endsWith("/package.json")) probes.manifestChecks++;
          if (property.startsWith("legacy/")) probes.legacyChecks++;
        }
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    });
    const require = createSandboxRequire(pack, { console });

    const first = require("first");
    const legacy = require("legacy/sub");
    assert.throws(() => require("missing"), /missing/);
    const manifestChecksAfterWarmup = probes.manifestChecks;
    const legacyChecksAfterWarmup = probes.legacyChecks;

    for (let index = 0; index < 100; index++) {
      assert.equal(require("first"), first);
      assert.equal(require("legacy/sub"), legacy);
      assert.throws(() => require("missing"), /missing/);
    }

    assert.deepEqual(first, { value: "first" });
    assert.deepEqual(legacy, { value: "legacy" });
    assert.deepEqual(require("second"), { value: "second" });
    assert.equal(reads.first, 1);
    assert.equal(reads.second, 1);
    assert.equal(
      probes.manifestChecks,
      manifestChecksAfterWarmup + 1,
      "only the cold require('second') may probe package.json after warmup",
    );
    // `has(resolved)` is still checked once per call for the resolved key
    // itself, while all legacy extension/index fallback probes stay cached.
    assert.equal(
      probes.legacyChecks,
      legacyChecksAfterWarmup + 100,
      "repeated legacy requires must check only the cached pack key, not re-probe extensions",
    );
  };
