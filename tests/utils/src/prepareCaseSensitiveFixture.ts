import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * Allocate a native fixture and measure whether it keeps two names that differ
 * only in case.
 *
 * The filesystem is used as it is: Linux usually keeps both, Windows and macOS
 * usually do not. An exclusive two-directory probe observes it. An EEXIST
 * refusal must preserve the first entry, its bytes and its identity before
 * callers select a representable recovery row. False records an unavailable
 * case-only subexperiment, not a passed test.
 *
 * @evidence contracts/common.md#principled-implementation Exclusive mkdir distinguishes two native entries from an existing alias; independent realpath/stat, listing and marker observations verify the collision leaves the original unchanged.
 * @evidence contracts/common.md#clear-and-simple-design One allocation and one native probe serve both topology consumers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only EEXIST selects unavailable capability after identity and no-mutation checks; permission, space and other failures propagate. The helper does not skip its consumer.
 * @evidence contracts/common.md#meaningful-documentation The prose distinguishes the measured capability and the caller-owned recovery row from successful case-only coverage.
 * @evidence contracts/portability.md#os-neutral-implementation Actual exclusive directory creation measures the supplied filesystem rather than inferring case policy from the platform.
 * @evidence contracts/performance.md#efficient-algorithms A constant-size isolated probe creates two entries and a marker and scans their fixed directory population.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each parent owns an independent capability observation; cached host-wide policy would not represent per-volume behavior.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The allocated child transfers to the caller on success and is removed on failure; its tracked parent owns later cleanup. Each exclusive probe is removed in finally; cleanup failures propagate.
 */
export function prepareCaseSensitiveFixture(parent: string): {
  directory: string;
  caseDistinct: boolean;
} {
  const directory = fs.mkdtempSync(path.join(parent, "native-case-fixture-"));
  try {
    const caseDistinct = probeCaseDistinctEntries(directory);
    if (!caseDistinct)
      console.log(
        "case-distinct capability unavailable; collision preserved native identity and bytes",
      );
    return { directory, caseDistinct };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

/** Observe exclusive native entries without changing the parent's case policy. */
function probeCaseDistinctEntries(directory: string): boolean {
  const probe = fs.mkdtempSync(path.join(directory, "case-capability-"));
  const upper = path.join(probe, "Entry");
  const lower = path.join(probe, "entry");
  try {
    fs.mkdirSync(upper);
    const marker = path.join(upper, "marker");
    fs.writeFileSync(marker, "unchanged native entry\n", { flag: "wx" });
    const before = fs.statSync(upper);
    try {
      fs.mkdirSync(lower);
    } catch (error) {
      assert.ok(error instanceof Error && "code" in error);
      assert.equal(error.code, "EEXIST");
      assert.equal(
        fs.realpathSync.native(lower),
        fs.realpathSync.native(upper),
      );
      const after = fs.statSync(lower);
      assert.deepEqual([after.dev, after.ino], [before.dev, before.ino]);
      assert.deepEqual(fs.readdirSync(probe), ["Entry"]);
      assert.deepEqual(fs.readdirSync(lower), ["marker"]);
      assert.equal(fs.readFileSync(marker, "utf8"), "unchanged native entry\n");
      return false;
    }
    assert.notEqual(
      fs.realpathSync.native(upper),
      fs.realpathSync.native(lower),
    );
    assert.deepEqual(fs.readdirSync(lower), []);
    assert.equal(fs.readFileSync(marker, "utf8"), "unchanged native entry\n");
    return true;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
}
