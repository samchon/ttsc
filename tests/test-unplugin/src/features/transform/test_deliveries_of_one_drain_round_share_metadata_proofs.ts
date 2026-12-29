import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscDeliveryFrontier } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscDeliveryFrontier";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { settleProjectMutationEvents } from "../../../../../packages/unplugin/src/core/transform/tracker/settleProjectMutationEvents";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies deliveries that joined one watcher drain round share successful
 * metadata proofs, and a later round or a failed proof does not
 * (samchon/ttsc#1967).
 *
 * Concurrent module requests settle the generation's trackers together, then
 * each used to prove the same uncovered inputs again. A proof read after the
 * round ended postdates every member's start, so it stands for all of them.
 *
 * 1. Observe a generation whose two modules import one hard-linked external
 *    declaration no notification covers, with one existing and one absent
 *    universal input, and earn their metadata witnesses.
 * 2. Settle twice concurrently and deliver both modules, counting the metadata
 *    reads of the declaration and the universal inputs. Settle again after the
 *    round ended and deliver once more.
 * 3. Withdraw the host tracker's authority, then fail it, and expect one complete
 *    snapshot per round, as for a result that carries no graph.
 * 4. Write through the other link, settle twice concurrently, and expect both
 *    deliveries to read and reject.
 *
 * @evidence contracts/testing.md#behavioral-verification The production settleProjectMutationEvents forms rounds and matchesCachedSource decides each delivery over a real hard link through the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations One read per round for an unchanged input, one more for a later round, and a read by each member after a real write follow from the issue's required behavior.
 * @evidence contracts/testing.md#distinguishing-cases Concurrent members of one round, a later round, a gap heard between two members, a round on the complete snapshot and a failed proof of either validator are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records drain through the production fallback in process; no watcher, compiler or host runs.
 */
export async function test_deliveries_of_one_drain_round_share_metadata_proofs(): Promise<void> {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(path.dirname(fixture.file));
  const second = path.join(root, "src", "second.ts");
  const secondSource = "export const second = 2;\n";
  const store = path.join(root, "store", "index.d.ts");
  const external = path.join(root, "node_modules", "external", "index.d.ts");
  fs.writeFileSync(second, secondSource);
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.mkdirSync(path.dirname(external), { recursive: true });
  fs.writeFileSync(store, "export declare const value: 1;\n");
  fs.linkSync(store, external);
  const descriptor = path.join(root, "node_modules", "plugin", "index.mjs");
  const absent = path.join(path.dirname(descriptor), "absent.json");
  fs.mkdirSync(path.dirname(descriptor), { recursive: true });
  fs.writeFileSync(descriptor, "export default {};\n");
  for (const file of [fixture.file, second, external, descriptor])
    fs.utimesSync(file, new Date(0), new Date(0));
  nextFilesystemTick();
  const probes = TestProject.tmpdir("ttsc-drain-round-clock-");
  let reads = 0;
  let walks = 0;
  const universal = { absent: 0, descriptor: 0 };
  const filesystem = transformFilesystem(
    createTtscTransformCache({
      lstat(file) {
        if (file === external) ++reads;
        if (file === descriptor) ++universal.descriptor;
        return fs.lstatSync(file, { bigint: true });
      },
      readdir(directory) {
        if (directory === path.join(root, "src")) ++walks;
        return fs.readdirSync(directory, { withFileTypes: true });
      },
      stat(file) {
        if (file === absent) ++universal.absent;
        return fs.statSync(file);
      },
    }),
  );
  const result = {
    ...fixture.good.result,
    hostInputs: [descriptor],
    hostInputHashes: {
      [descriptor]: createHash("sha256")
        .update(fs.readFileSync(descriptor))
        .digest("hex"),
    },
    hostInputRealpaths: {
      [descriptor]: fs.realpathSync.native(descriptor),
    },
    graph: {
      edges: { "src/main.ts": [external], "src/second.ts": [external] },
      configs: [],
      globals: [],
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  const tracker = (covered: string[]): TtscProjectMutationTracker => ({
    changes: new Set<string>(),
    changesOmitted: false,
    close: () => undefined,
    contentAuthoritative: true,
    covered: new Set(covered),
    failed: false,
    membershipChanged: false,
    unverified: false,
  });
  try {
    const cached = observeValidationUnitGeneration(root, result);
    cached.hostInputValidation!.directMissing!.add(absent);
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(cached, probes);
    const project = tracker([fixture.file, second]);
    cached.projectMutationTracker = project;
    const host = tracker([]);
    cached.hostInputMutationTracker = host;
    const deliver = (
      file: string,
      source: string,
      frontier: TtscDeliveryFrontier,
    ) =>
      matchesCachedSource(cached, file, source, undefined, {
        ...TtscGenerationProof.create(cached, file, undefined, true),
        frontier,
      });

    // 1. Earn the external declaration's metadata witness.
    assert.equal(
      deliver(
        fixture.file,
        fixture.source,
        await settleProjectMutationEvents(cached),
      ),
      true,
    );

    // 2. Two members of one round read the declaration once.
    const [first, joined] = await Promise.all([
      settleProjectMutationEvents(cached),
      settleProjectMutationEvents(cached),
    ]);
    assert.equal(first, joined, "concurrent settlements join one round");
    reads = 0;
    Object.assign(universal, { absent: 0, descriptor: 0 });
    assert.equal(deliver(fixture.file, fixture.source, first), true);
    const proven = { ...universal };
    assert.ok(proven.absent > 0 && proven.descriptor > 0);
    assert.equal(deliver(second, secondSource, joined), true);
    assert.equal(reads, 1, "one read per round");
    assert.deepEqual(universal, proven, "universal inputs are shared too");

    // A later round proves again.
    const later = await settleProjectMutationEvents(cached);
    assert.notEqual(
      later,
      first,
      "a settlement after the round starts another",
    );
    assert.equal(deliver(second, secondSource, later), true);
    assert.equal(reads, 2);

    // 3. A lost host proof sends the round to one complete snapshot, whether
    // the tracker recovers with it or has failed for good.
    const lostLedger = new TestFailureLedger();
    for (const lost of ["unverified", "failed"] as const) {
      await lostLedger.rowAsync(`lost host proof (${lost})`, async () => {
        host[lost] = true;
        try {
          const [complete, sharing] = await Promise.all([
            settleProjectMutationEvents(cached),
            settleProjectMutationEvents(cached),
          ]);
          reads = 0;
          assert.equal(
            deliver(fixture.file, fixture.source, complete),
            true,
            lost,
          );
          assert.ok(reads > 0, `${lost}: the complete snapshot reads`);
          reads = 0;
          assert.equal(deliver(second, secondSource, sharing), true, lost);
          assert.equal(reads, 0, `${lost}: its round shares the snapshot`);
          assert.equal(
            deliver(
              second,
              secondSource,
              await settleProjectMutationEvents(cached),
            ),
            true,
            lost,
          );
          assert.ok(reads > 0, `${lost}: a later round proves again`);
        } finally {
          host[lost] = false;
        }
      });
    }
    lostLedger.throwIfFailed("lost host proof drain round rows failed");

    // A result without a graph always proves the complete snapshot.
    const graphless = { ...result, graph: undefined };
    TRANSFORM_RESULT_FILESYSTEM.set(graphless, filesystem);
    const whole = observeValidationUnitGeneration(root, graphless);
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(whole, probes);
    const rounds = await Promise.all([
      settleProjectMutationEvents(whole),
      settleProjectMutationEvents(whole),
    ]);
    const shared = rounds.map((frontier) => {
      walks = 0;
      assert.equal(
        matchesCachedSource(whole, fixture.file, fixture.source, undefined, {
          ...TtscGenerationProof.create(whole, fixture.file, undefined, true),
          frontier,
        }),
        true,
      );
      return walks > 0;
    });
    assert.deepEqual(shared, [true, false], "one snapshot per round");

    // A gap heard after a member's walk is not closed by that walk.
    const [walking, gapped] = await Promise.all([
      settleProjectMutationEvents(cached),
      settleProjectMutationEvents(cached),
    ]);
    project.unverified = true;
    assert.equal(deliver(fixture.file, fixture.source, walking), true);
    assert.equal(project.unverified, false);
    const added = path.join(root, "src", "added.ts");
    fs.writeFileSync(added, "export {};\n");
    project.unverified = true;
    assert.equal(
      deliver(second, secondSource, gapped),
      false,
      "a later gap walks again",
    );
    assert.equal(project.unverified, true);
    fs.rmSync(added);
    project.unverified = false;

    // A lost host proof is not restored by reads made before it was lost.
    const [reading, losing] = await Promise.all([
      settleProjectMutationEvents(cached),
      settleProjectMutationEvents(cached),
    ]);
    assert.equal(deliver(fixture.file, fixture.source, reading), true);
    const described = fs.readFileSync(descriptor);
    fs.writeFileSync(descriptor, "export default { changed: true };\n");
    host.unverified = true;
    assert.equal(
      deliver(second, secondSource, losing),
      false,
      "a change before the gap is read",
    );
    assert.equal(host.unverified, true, "its authority stays lost");
    fs.writeFileSync(descriptor, described);
    host.unverified = false;
    const [probing, missed] = await Promise.all([
      settleProjectMutationEvents(cached),
      settleProjectMutationEvents(cached),
    ]);
    assert.equal(deliver(fixture.file, fixture.source, probing), true);
    fs.writeFileSync(absent, "{}\n");
    host.unverified = true;
    assert.equal(
      deliver(second, secondSource, missed),
      false,
      "a file that appeared before the gap is probed",
    );
    assert.equal(host.unverified, true);
    fs.rmSync(absent);
    host.unverified = false;

    // 4. A failed proof is not shared, by either validator.
    fs.writeFileSync(store, "export declare const value: 22;\n");
    const [failing, member] = await Promise.all([
      settleProjectMutationEvents(cached),
      settleProjectMutationEvents(cached),
    ]);
    reads = 0;
    assert.equal(deliver(fixture.file, fixture.source, failing), false);
    assert.equal(deliver(second, secondSource, member), false);
    assert.equal(reads, 2, "each member reads after a failure");
    host.failed = true;
    const [rejecting, rejected] = await Promise.all([
      settleProjectMutationEvents(cached),
      settleProjectMutationEvents(cached),
    ]);
    assert.equal(deliver(fixture.file, fixture.source, rejecting), false);
    reads = 0;
    assert.equal(deliver(second, secondSource, rejected), false);
    assert.ok(reads > 0, "a failed snapshot is not shared");
  } finally {
    fixture.dispose();
  }
}
