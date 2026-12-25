import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pluginSourceDigest } from "ttsc/plugin-source";

import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { pluginSourceFilesDigest } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceFilesDigest";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a plugin source's files are read again only when their metadata
 * moved since the digest last read under it, or cannot vouch for their bytes.
 *
 * A plugin source its tracker cannot vouch for is re-proven on every delivery:
 * on macOS, one outside the project root, whose stream no probe proves
 * delivered (samchon/ttsc#1453). Reading its files each time cost 169 ms for
 * typia's 622-file module root, on every delivery. The digest is now kept while
 * the metadata of exactly the files it reads holds still, and only once every
 * stamp provably left its clock tick before the read, so no later write can
 * keep the metadata; the rule the universal entries' signatures follow.
 *
 * Whether the digest was kept or read is observed through the filesystem the
 * adapter is handed: an embedder's operations whose metadata holds still while
 * the bytes change. A kept digest then still describes the old bytes, and a
 * read one follows the new, as ttsc's own digest does.
 *
 * 1. Write a source whose stamps lie in the past, mint the clock reference, and
 *    assert the digest equals ttsc's. Hold the metadata, edit a file, and
 *    assert the digest is kept.
 * 2. Release the metadata, and assert the digest follows the edit. Hold it again
 *    and edit again, and assert the digest follows that edit too: the edited
 *    stamp is not yet separable from the clock reference, so nothing was kept.
 *    Mint a newer clock reference, and assert the digest is read once and then
 *    kept again.
 * 3. With every present file's metadata held, add a file, and remove one, and
 *    assert each is read again: the file set is part of the signature.
 * 4. Keep the digest, then leave the filesystem with no clock reference, as a
 *    failed refresh does, and assert the unchanged signature is not reused: a
 *    reference minted now is what rules out a write that a clock rollback put
 *    into a recorded stamp's tick.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls pluginSourceFilesDigest against controlled lstat and compares current digests with ttsc pluginSourceDigest; checks retained old bytes, rereads after edits, nonseparable stamps, refreshed clock, file addition/removal and absent clock reference.
 * @evidence contracts/testing.md#independent-expectations ttsc pluginSourceDigest reads current file content independently of the adapter metadata memo; changed bytes must disagree with a retained old digest. Shared upstream source discovery remains an oracle limitation for omissions common to both digest providers.
 * @evidence contracts/testing.md#distinguishing-cases Covers separable and nonseparable stamps, metadata-held byte changes, renewed and removed references, and file set changes. With no reference, each source file supplies metadata only once because publication is already refused.
 * @evidence contracts/testing.md#execution-ownership The test-unplugin feature runner calls authored pluginSourceFilesDigest and refreshFilesystemClockReference directly. Native fixture enumeration and byte hashing are portable filesystem operations; neither pluginSourceDigest nor its selector starts Go, compiles a binary, installs a consumer or starts a product host.
 */
export async function test_plugin_source_files_are_read_again_only_when_their_metadata_moves(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-plugin-source-reads-"),
  );
  const source = path.join(root, "plugin");
  const reference = path.join(root, "clock");
  fs.mkdirSync(reference);
  TestProject.copyDirectory(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "packages/unplugin/test/fixtures/plugin-source-baseline",
    ),
    source,
  );
  const main = path.join(source, "main.go");
  const files = () =>
    fs
      .readdirSync(source, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));
  /** Take every stamp out of the tick of any reference minted from now on. */
  const settle = () => {
    const past = new Date(Date.now() - 3_600_000);
    for (const file of files()) fs.utimesSync(file, past, past);
    nextFilesystemTick();
  };

  const held = new Map<string, fs.BigIntStats>();
  const observed = new Set<string>();
  let fileObservations = 0;
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat: (location) => {
      const key = path.resolve(location);
      if (observed.has(key)) fileObservations++;
      return held.get(key) ?? DEFAULT_FILESYSTEM_OPERATIONS.lstat(location);
    },
  };
  /** Hold every present file's metadata where it stands now. */
  const hold = () => {
    held.clear();
    for (const file of files())
      held.set(path.resolve(file), DEFAULT_FILESYSTEM_OPERATIONS.lstat(file));
  };
  const release = () => held.clear();
  const mint = () => refreshFilesystemClockReference(reference, filesystem);
  const digest = () => pluginSourceFilesDigest(source, filesystem);
  const edit = (content: string) => fs.appendFileSync(main, content);

  // 1. Read, then kept while the metadata holds.
  settle();
  mint();
  const first = digest();
  assert.equal(first, pluginSourceDigest(source));
  hold();
  edit("// one\n");
  assert.equal(digest(), first, "kept while the metadata holds");
  assert.notEqual(pluginSourceDigest(source), first);

  // 2. An edit is read, and its stamp is not yet separable.
  release();
  assert.equal(digest(), pluginSourceDigest(source), "an edit is read");
  hold();
  edit("// two\n");
  assert.equal(
    digest(),
    pluginSourceDigest(source),
    "a stamp inside the reference's tick is not kept",
  );
  release();

  // A newer reference lets the digest be kept again.
  settle();
  mint();
  const kept = digest();
  assert.equal(kept, pluginSourceDigest(source));
  hold();
  edit("// three\n");
  assert.equal(digest(), kept, "kept again");
  release();

  // 3. A file added, and one removed, under held metadata.
  settle();
  mint();
  digest();
  hold();
  fs.writeFileSync(path.join(source, "extra.go"), "package main\n");
  assert.equal(digest(), pluginSourceDigest(source), "a new file is read");
  release();
  settle();
  mint();
  digest();
  hold();
  fs.rmSync(path.join(source, "internal", "rules", "rule.go"));
  assert.equal(digest(), pluginSourceDigest(source), "a removal is read");
  release();

  // 4. Kept, then no reference: the unchanged signature is not reused.
  settle();
  mint();
  const before = digest();
  hold();
  edit("// four\n");
  assert.equal(digest(), before, "kept under a reference");
  refreshFilesystemClockReference(undefined, filesystem);
  for (const file of files()) observed.add(path.resolve(file));
  assert.equal(
    digest(),
    pluginSourceDigest(source),
    "a signature no reference separates is not reused, as after a clock rollback",
  );
  assert.equal(
    fileObservations,
    observed.size,
    "an unseparable digest needs no post-read metadata walk",
  );
}
