import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies each kind of observation in a build environment's witness is
 * compared with what the disk holds now, and moves on only by a proof.
 *
 * The witness is all that lets a launch skip Go. A kind that is not compared
 * keeps an old toolchain, and one that never settles hashes it on every
 * launch.
 *
 * 1. Observe a file, its content, a listing, a link and a folder. Remove each: the
 *    witness holds no more.
 * 2. Mark a witness as unproven: neither its watch inputs nor its retry baseline
 *    treat the mark as a file.
 * 3. Settle a listing by its folder's stamp only while the folder stands still,
 *    and a content only beside the stamp of its file. An entry that arrived
 *    within one tick of the clock leaves the stamp as it was
 *    (samchon/ttsc#3838).
 * 4. Move the change time of a file by a hard link, and carry the records over an
 *    equal reading. Leave them after a reading that does not cover the file.
 *
 * @evidence contracts/testing.md#behavioral-verification PluginBuildEnvironmentWitness runs over real files, folders and links.
 * @evidence contracts/testing.md#independent-expectations The verdicts follow from what each row removes or links. The clock reference lies an hour ahead, so every stamp is settled.
 * @evidence contracts/testing.md#distinguishing-cases Every observation holds before its removal. A folder that moved, and one whose stamp hides that it did, stand beside a still one, and a reading without the file beside an equal one.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder that starts nothing.
 */
export function test_environment_witness_judges_every_kind_of_observation(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-witness-"));
  const at = (name: string): string => path.join(root, name);
  const folder = (name: string): string => {
    fs.mkdirSync(at(name));
    fs.writeFileSync(path.join(at(name), "entry"), "entry");
    return at(name);
  };
  const type = process.platform === "win32" ? "junction" : "dir";

  // 1. Every kind of observation ends with what it observed.
  for (const [kind, observe] of [
    ["file", (w, file) => PluginBuildEnvironmentWitness.add(w, file)],
    [
      "content",
      (w, file) =>
        void PluginBuildEnvironmentWitness.executableDigest(
          path.join(file, "entry"),
          w,
        ),
    ],
    [
      "listing",
      (w, file) => void PluginBuildEnvironmentWitness.sdkEntries(file, w),
    ],
    ["link", (w, file) => PluginBuildEnvironmentWitness.addLink(w, file)],
    [
      "folder",
      (w, file) => PluginBuildEnvironmentWitness.addDirectoryIdentity(w, file),
    ],
  ] satisfies [
    string,
    (witness: PluginBuildEnvironmentWitness.Record, file: string) => void,
  ][]) {
    const observed = folder(`target-${kind}`);
    const file = kind === "link" ? at("linked") : observed;
    if (kind === "link") fs.symlinkSync(observed, file, type);
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    observe(witness, file);
    assert.equal(witness.size, 1, kind);
    assert.equal(PluginBuildEnvironmentWitness.holds(witness), true, kind);
    fs.rmSync(file, { recursive: true });
    assert.equal(PluginBuildEnvironmentWitness.holds(witness), false, kind);
  }
  assert.throws(
    () =>
      PluginBuildEnvironmentWitness.sdkEntries(path.join(folder("a"), "entry")),
    { code: "ENOTDIR" },
  );

  // 2. The mark of an unproven toolchain names no file.
  const kept = folder("kept");
  const marked: PluginBuildEnvironmentWitness.Record = new Map();
  PluginBuildEnvironmentWitness.add(marked, kept);
  const [[key, state]] = [...marked] as [[string, string]];
  PluginBuildEnvironmentWitness.requireToolchainProbe(marked);
  assert.deepEqual(PluginBuildEnvironmentWitness.watchInputs([marked], root), {
    [kept]: { entries: [[key, state]] },
  });
  assert.deepEqual(PluginBuildEnvironmentWitness.retryBaseline(marked), [
    [key, state],
  ]);

  // 3. A settled stamp takes the place of a listing or a digest.
  const { dev } = fs.statSync(root, { bigint: true });
  const references = new Map([
    [dev, BigInt(Date.now() + 3_600_000) * 1_000_000n],
  ]);
  const store = { listings: new Set([dev]), references };
  for (const moves of ["not", "later", "within one tick"]) {
    const directory = folder(`listed-${moves}`);
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    PluginBuildEnvironmentWitness.sdkEntries(directory, witness);
    const before = [...witness.keys()];
    if (moves !== "not") fs.writeFileSync(path.join(directory, "another"), "");
    if (moves === "within one tick") {
      // The names from before stand beside the stamp of the folder as it is.
      const [[key, listing]] = [...witness] as [[string, string]];
      const stamp: PluginBuildEnvironmentWitness.Record = new Map();
      PluginBuildEnvironmentWitness.add(stamp, directory);
      witness.set(
        key,
        stamp.get(directory)! + listing.slice(listing.indexOf("\0")),
      );
    }
    assert.equal(
      PluginBuildEnvironmentWitness.promoteListings(witness, store),
      moves === "not",
      moves,
    );
    assert.deepEqual(
      [...witness.keys()],
      moves === "not" ? [directory] : before,
      moves,
    );
  }
  const program = path.join(kept, "entry");
  for (const stamped of [true, false]) {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    if (stamped) PluginBuildEnvironmentWitness.add(witness, program);
    PluginBuildEnvironmentWitness.executableDigest(program, witness);
    const before = witness.size;
    assert.equal(
      PluginBuildEnvironmentWitness.promoteExecutables(
        witness,
        () => references,
      ),
      false,
    );
    assert.equal(before - witness.size, stamped ? 1 : 0);
  }

  // 4. A hard link moves nothing but the change time of the program.
  const observe = (
    ...files: string[]
  ): PluginBuildEnvironmentWitness.Record => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    for (const file of files) PluginBuildEnvironmentWitness.add(witness, file);
    return witness;
  };
  const still = observe(kept);
  assert.equal(
    PluginBuildEnvironmentWitness.renew([still], () =>
      assert.fail("nothing moved"),
    ),
    true,
  );
  const old = observe(program);
  const uncovered = observe(program);
  nextFilesystemTick(root);
  fs.linkSync(program, at("installed"));
  const late = observe(program);
  assert.equal(PluginBuildEnvironmentWitness.holds(old), false);
  assert.equal(
    PluginBuildEnvironmentWitness.renew([uncovered], () => new Map()),
    false,
  );
  assert.equal(PluginBuildEnvironmentWitness.holds(uncovered), false);
  assert.equal(
    PluginBuildEnvironmentWitness.renew([old, late, still], () =>
      observe(program),
    ),
    true,
  );
  for (const witness of [old, late, still])
    assert.equal(PluginBuildEnvironmentWitness.holds(witness), true);
  assert.equal(still.has(program), false, "a record keeps its own files");
}
