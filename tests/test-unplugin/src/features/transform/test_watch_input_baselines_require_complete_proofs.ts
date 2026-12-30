import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";

import type { TtscWatchInputEvidence } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInputEvidence";
import type { TtscWatchInputKeyBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInputKeyBaseline";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { captureWatchInputFileBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputFileBaseline";
import { watchInputEvidenceMatchesBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesBaseline";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that an input's identity alone cannot validate a cache entry.
 *
 * 1. Capture a missing candidate with discovery and with full observation.
 * 2. Compare valid negative observations with empty and malformed proofs.
 * 3. Distinguish absent, unreadable and successfully recorded plugin trees.
 *
 * @evidence contracts/testing.md#behavioral-verification Both production capture paths supply the shared comparison with the same native spelling.
 * @evidence contracts/testing.md#independent-expectations The candidate was never created. Its failed read and negative file predicate are facts, while an omitted predicate or tree digest proves nothing.
 * @evidence contracts/testing.md#distinguishing-cases Unknown codecs and empty records carry the correct identity. Two missing or null tree fields would compare equal without the digest check.
 * @evidence contracts/testing.md#execution-ownership This unit owns the temporary directory and supplies serialized tree fields without invoking a plugin build.
 */
export async function test_watch_input_baselines_require_complete_proofs(): Promise<void> {
  const file = path.join(TestProject.tmpdir("ttsc-proofs-"), "absent.ts");
  const narrow = captureWatchInputFileBaseline(file);
  const broad = captureWatchInputBaseline(file);
  assert.ok(narrow);
  assert.ok(broad);
  const evidence = { identity: narrow.identity, missing: true };
  const matches = (
    state: unknown,
    baseline: TtscWatchInputKeyBaseline,
    fields: object = {},
  ) =>
    watchInputEvidenceMatchesBaseline(
      { ...evidence, ...fields, state } as TtscWatchInputEvidence,
      baseline,
    );
  const predicates = (observation: unknown) => ({
    codec: "predicates",
    observation,
  });
  assert.equal(
    matches(predicates({}), narrow),
    false,
    "empty predicates accepted by path identity",
  );
  const ledger = new TestFailureLedger();
  for (const [label, baseline] of [
    ["narrow", narrow],
    ["broad", broad],
  ] as const) {
    ledger.row(`${label}: valid negative fileExists`, () => {
      assert.ok(matches(predicates({ fileExists: false }), baseline));
    });
    for (const state of [
      null,
      { codec: "future", observation: { fileExists: false } },
      { codec: "predicates" },
      predicates({ future: true }),
      predicates({ nativePredicates: [] }),
      predicates({ fileExists: false, readFile: {} }),
      predicates({ readFile: { ok: false, hash: "unexpected" } }),
    ]) {
      const serialized = JSON.stringify(state);
      ledger.row(`${label}: malformed ${serialized}`, () => {
        assert.equal(matches(state, baseline), false, serialized);
      });
    }
  }
  const read = predicates({ readFile: { ok: false } });
  assert.equal(matches(read, narrow), false);
  assert.ok(matches(read, broad));
  for (const invalid of [{ missing: null }, { unavailable: "unknown" }]) {
    const serialized = JSON.stringify(invalid);
    ledger.row(`invalid field ${serialized}`, () => {
      assert.equal(matches(read, broad, invalid), false, serialized);
    });
  }
  ledger.throwIfFailed("watch input baseline proof rows failed");
  assert.equal(
    matches({ codec: "graph", hash: broad.graphHash, realpath: 0 }, broad),
    false,
  );
  assert.equal(matches({ codec: "tree" }, broad), false);
  assert.equal(
    matches({ codec: "tree", digest: null }, { ...broad, tree: null }),
    false,
  );
  const digest = "a".repeat(64);
  assert.ok(matches({ codec: "tree", digest }, { ...broad, tree: digest }));
}
