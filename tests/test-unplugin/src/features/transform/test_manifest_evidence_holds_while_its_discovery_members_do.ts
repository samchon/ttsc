import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DiscoveryManifestProjection } from "ttsc/internal/compiler-input";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { matchesRecordedInput } from "../../../../../packages/unplugin/src/core/transform/validation/matchesRecordedInput";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { evidencedWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/evidencedWatchInput";
import { watchInputEvidenceHolds } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceHolds";
import { watchInputEvidenceMatchesDisk } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesDisk";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a generation, the record of it and a watcher give one answer about
 * an edited package manifest that plugin discovery alone read.
 *
 * Only the generation knew which members were read. An edit of `scripts` moved
 * the stored evidence, so a restart and a development server ran every module
 * of the project again (samchon/ttsc#3938).
 *
 * 1. Record a manifest with its projection, and take its evidence from the
 *    generation.
 * 2. Edit, break and remove the manifest, and ask the three comparisons each time.
 * 3. Repeat an edit with a generation that has no projection, and with evidence of
 *    another file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production comparisons read a real manifest after each real edit, from evidence that the production derivation made and JSON carried.
 * @evidence contracts/testing.md#independent-expectations Plugin discovery installs packages from `devDependencies` and reads no `scripts` or `description`. Each answer is a literal.
 * @evidence contracts/testing.md#distinguishing-cases Members nobody reads, a member that discovery reads, text that is no JSON and an absent file. The same edit counts as a change without a projection, and a projection does not excuse another identity.
 * @evidence contracts/testing.md#execution-ownership One synchronous unit over a temporary project. No compiler, watcher or host starts.
 */
export function test_manifest_evidence_holds_while_its_discovery_members_do(): void {
  const manifest = { name: "app", version: "1.0.0", scripts: { build: "a" } };
  const original = JSON.stringify(manifest);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"include":["src"]}',
      "package.json": original,
      "src/main.ts": "export {};\n",
    }),
  );
  const file = path.join(root, "package.json");
  const tsconfig = path.join(root, "tsconfig.json");
  const recorded = captureWatchInputBaseline(file);
  const projection = DiscoveryManifestProjection.of(fs.readFileSync(file));
  assert.ok(recorded !== undefined && projection !== undefined);

  const generation = (projections: Record<string, string> | undefined) => {
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: readProjectMembershipPolicy(tsconfig),
      projectRoot: root,
      result: {
        type: "success",
        typescript: {},
        ...(projections === undefined
          ? {}
          : { discoveryManifestProjections: projections }),
      },
      tsconfig,
    };
    const state = envelopeDerivation(cached);
    cached.externalInputHashes = {
      [state.identityContext.resolve(file).key]: recorded.hostHash,
    };
    const { evidence } = evidencedWatchInput(
      cached,
      state,
      file,
      (input) => input,
    );
    assert.ok(evidence !== undefined);
    return { cached, evidence: JSON.parse(JSON.stringify(evidence)) };
  };
  const known = generation({ [file]: projection });
  const unknown = generation(undefined);

  const ledger = new TestFailureLedger();
  const edited = (change: object): string =>
    JSON.stringify({ ...manifest, ...change });
  for (const [name, { cached, evidence }, text, expected] of [
    ["no edit", known, original, true],
    ["scripts", known, edited({ scripts: { build: "b" } }), true],
    ["description", known, edited({ description: "an app" }), true],
    [
      "devDependencies",
      known,
      edited({ devDependencies: { "left-pad": "1.0.0" } }),
      false,
    ],
    ["no JSON", known, "{", false],
    ["no file", known, undefined, false],
    ["no edit, no projection", unknown, original, true],
    ["scripts, no projection", unknown, edited({ scripts: {} }), false],
  ] as const)
    ledger.row(name, () => {
      if (text === undefined) fs.rmSync(file);
      else fs.writeFileSync(file, text);
      const baseline = captureWatchInputBaseline(file);
      assert.ok(baseline !== undefined);
      assert.deepEqual(
        {
          generation: matchesRecordedInput(cached, file),
          record: watchInputEvidenceMatchesDisk(file, evidence),
          watcher: watchInputEvidenceHolds(file, evidence, baseline),
        },
        { generation: expected, record: expected, watcher: expected },
      );
    });
  ledger.row("another identity", () => {
    fs.writeFileSync(file, edited({ scripts: {} }));
    assert.equal(
      watchInputEvidenceHolds(
        file,
        { ...known.evidence, identity: "another file" },
        captureWatchInputBaseline(file)!,
      ),
      false,
    );
  });
  ledger.throwIfFailed("the comparisons of one manifest disagree");
}
