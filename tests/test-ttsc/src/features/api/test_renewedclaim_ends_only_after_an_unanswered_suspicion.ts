import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, fs, path } from "../../internal/script-unit";

/**
 * Verifies a claim of another process table ends only when its owner also
 * misses the renewal after a collector suspected it.
 *
 * A collector took one old date for an ended owner. A machine that slept for a
 * month, a paused container and a corrected clock leave the same date on the
 * claim of a live one, and one refused renewal ended all later ones
 * (samchon/ttsc#2561).
 *
 * 1. Judge claims of several ages twice, with a clock the case passes in: only one
 *    that stayed unanswered for more than two days ends.
 * 2. Answer a suspicion: the claim lives, and a later silence starts anew.
 * 3. Renew claims whose write is refused or finds nothing: the refused one is
 *    tried again, the missing one is forgotten, and none is written twice a
 *    day. A clock set back makes a renewal due as well.
 *
 * @evidence contracts/testing.md#behavioral-verification The production rule reads and writes real modification times, and the production renewal calls the write it is given.
 * @evidence contracts/testing.md#independent-expectations The ages around a month and two days are authored; the expected answers and writes are written out.
 * @evidence contracts/testing.md#distinguishing-cases Each row differs in its age, its wait or the answer in between, and a refused write contrasts with a missing claim.
 * @evidence contracts/testing.md#execution-ownership The case owns its files, releases its claims, passes the clock and starts no process.
 */
export function test_renewedclaim_ends_only_after_an_unanswered_suspicion(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-renewed-claim-"),
  );
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const write = (name: string, time: number): string => {
    const file = path.join(root, name);
    fs.writeFileSync(file, name);
    fs.utimesSync(file, new Date(time), new Date(time));
    return file;
  };

  // 1. The age at the first look, the wait and the second answer.
  const ledger = new TestFailureLedger();
  for (const [name, written, wait, ended] of [
    ["recent", now - 29 * day, 0.5 * day, false],
    ["unanswered", now - 31 * day, 2.1 * day, true],
    ["soon", now - 31 * day, 1.9 * day, false],
    ["ancient", 0, 2.1 * day, true],
    ["ancient, soon", 0, 1.9 * day, false],
    ["future", now + 400 * day, 2.1 * day, false],
  ] as const)
    ledger.row(name, () => {
      const file = write(name, written);
      assert.equal(RenewedClaim.abandoned(file, now), false);
      assert.equal(RenewedClaim.abandoned(file, now + wait), ended);
      assert.equal(fs.readFileSync(file, "utf8"), name);
    });
  ledger.throwIfFailed("a claim ended at the wrong age");
  assert.equal(RenewedClaim.abandoned(path.join(root, "none"), now), false);

  // 2. An owner that woke after the suspicion.
  const woken = write("woken", now - 31 * day);
  assert.equal(RenewedClaim.abandoned(woken, now), false);
  write("woken", now + day);
  for (const [later, ended] of [
    [3, false],
    [32, false],
    [33, false],
    [35, true],
  ] as const)
    assert.equal(
      RenewedClaim.abandoned(woken, now + later * day),
      ended,
      `${later} days`,
    );

  // 3. The owner's side.
  const claims = ["written", "refused", "missing", "notdir"].map((name) =>
    path.join(root, name),
  );
  const renewal = (time: number): string[] => {
    const tried: string[] = [];
    RenewedClaim.renew(time, (file) => {
      const name = path.basename(file);
      // Other cases of this process may hold claims of their own.
      if (!claims.includes(file)) return;
      tried.push(name);
      if (name === "written") return;
      throw Object.assign(new Error(name), {
        code:
          name === "missing" ? "ENOENT" : name === "notdir" ? "ENOTDIR" : "EIO",
      });
    });
    return tried;
  };
  try {
    for (const claim of claims) RenewedClaim.add(claim);
    assert.deepEqual(renewal(now + 0.5 * day), []);
    assert.deepEqual(renewal(now + 2 * day), [
      "written",
      "refused",
      "missing",
      "notdir",
    ]);
    assert.deepEqual(renewal(now + 2.1 * day), ["refused"]);
    assert.deepEqual(renewal(now + 0.5 * day), ["written"]);
    RenewedClaim.remove(claims[0]!);
    assert.deepEqual(renewal(now + 9 * day), ["refused"]);
  } finally {
    for (const claim of claims) RenewedClaim.remove(claim);
  }
}
