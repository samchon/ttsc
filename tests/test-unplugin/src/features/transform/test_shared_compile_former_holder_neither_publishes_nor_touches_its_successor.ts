import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscSharedCompilePublication } from "../../../../../packages/unplugin/src/core/transform/session/TtscSharedCompilePublication";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";

/**
 * Verifies a holder whose lock was taken over neither publishes over its
 * successor nor removes the successor's lock on release, and that two workers
 * reclaiming one abandoned lock end with one holder.
 *
 * A lock whose heartbeat went stale is taken over, but the former holder may
 * still be alive, finishing a slow compile. It published without checking it
 * still owned the lock, so its older answer replaced the successor's, and its
 * heartbeat kept touching the successor's lock. Two reclaimers removed the lock
 * by path, so the second removed the first's fresh lock (samchon/ttsc#1515).
 *
 * 1. Claim A, and claim B, which watches A's lock stay silent past the takeover
 *    bound and takes it over.
 * 2. Publish B, then A, and release A.
 * 3. Assert B's publication and B's lock remain.
 * 4. Let two claims race to reclaim a silent lock: one holds the lock, the other
 *    waits for it, and takes it only once it is released.
 * 5. Claim over locks another process left, and count the looks before each is
 *    taken: of a gone, a live and a foreign owner and of none, silent and not.
 * 6. Leave the lock and the partial write of a killed holder to two waiters: one
 *    finishes the compile and the other adopts it.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls claimSharedCompile directly over real lock directories and a supplied steady clock; publishes successor then former-holder payloads, and asserts only the successor publication/token survive, with one winner among two reclaimers and final removal.
 * @evidence contracts/testing.md#independent-expectations Exclusive ownership requires a displaced token to authorize neither publication nor release. Literal successor scratch path and unequal owner tokens establish fencing independently of takeover computation.
 * @evidence contracts/testing.md#distinguishing-cases Owns stale takeover, late publication/release, two simultaneous reclaimers and subsequent acquisition after release. A gone owner is told from a live one at the first look; an old date, a renewed one and a sleeping waiter are told from watched silence, for named and unnamed locks. After a killed holder one waiter compiles and one adopts, and a dead writer's partial file goes while a live writer's stays. Every acquired holder is released even if an assertion fails, including pending reclaimers. Heartbeat modification times are not measured. No native host or cross-process contention is exercised.
 * @evidence contracts/testing.md#execution-ownership Unit test: calls the real claimSharedCompile against a temporary store directory in one process, moving the waiter's clock by hand and awaiting the claims; publications are handwritten payloads. No compile, native host or second process runs.
 */
export async function test_shared_compile_former_holder_neither_publishes_nor_touches_its_successor(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-unplugin-shared-fence-");
  const identity = "a".repeat(32);
  const state = "b".repeat(64);
  const lock = path.join(store, `${identity}-${state}.lock`);
  const publicationFile = path.join(store, `${identity}-${state}.json`);
  const publication = (scratch: string): TtscSharedCompilePublication => ({
    externalInputHashes: {},
    externalInputRealpaths: {},
    result: {
      type: "success",
      typescript: {},
    } as unknown as TtscSharedCompilePublication["result"],
    scratchDirectory: path.resolve(scratch),
  });
  /**
   * A waiter's steady clock. Each pause moves it on by `step`, and `look` hears
   * how many looks at the lock came before.
   */
  const watching = (
    step: () => number,
    look: (looks: number) => void = () => undefined,
  ) => {
    let time = 0;
    let looks = 0;
    return {
      now: () => time,
      pause: async () => {
        look(++looks);
        time += step();
        await new Promise((resolve) => setImmediate(resolve));
      },
    };
  };

  type Claim = Awaited<ReturnType<typeof claimSharedCompile>>;
  const holders = new Set<Extract<NonNullable<Claim>, { kind: "compile" }>>();
  const pending: Promise<Claim>[] = [];
  let closing = false;
  const acquire = (
    adopt = false,
    clock: Partial<ReturnType<typeof watching>> = {},
  ): Promise<Claim> => {
    const promise = claimSharedCompile(
      store,
      identity,
      state,
      adopt ? { adopt, environment: {}, ...clock } : { adopt, ...clock },
    ).then((claim) => {
      if (claim?.kind === "compile") {
        holders.add(claim);
        if (closing) claim.release();
      }
      return claim;
    });
    pending.push(promise);
    return promise;
  };
  try {
    const former = await acquire();
    assert.equal(former?.kind, "compile");
    const successor = await acquire(
      false,
      watching(() => 1_000),
    );
    assert.equal(successor?.kind, "compile", "a silent lock is taken over");
    if (former?.kind !== "compile" || successor?.kind !== "compile") return;
    const successorToken = fs.readFileSync(path.join(lock, "owner"), "utf8");

    await successor.publish(publication("/successor"));
    await former.publish(publication("/former"));
    former.release();
    assert.equal(
      JSON.parse(fs.readFileSync(publicationFile, "utf8")).scratchDirectory,
      path.resolve("/successor"),
      "the former holder does not replace its successor's publication",
    );
    assert.equal(
      fs.readFileSync(path.join(lock, "owner"), "utf8"),
      successorToken,
      "the former holder leaves its successor's lock alone",
    );
    successor.release();

    const stale = await acquire();
    assert.equal(stale?.kind, "compile");
    const settled: string[] = [];
    // The clock stops with the first takeover, so the winner stays unsuspected.
    let after = 0;
    const racing = watching(
      () => (settled.length === 0 ? 1_000 : 0),
      () => void (settled.length !== 0 && (after += 1)),
    );
    const first = acquire(false, racing).then(
      (claim) => (settled.push("first"), claim),
    );
    const second = acquire(false, racing).then(
      (claim) => (settled.push("second"), claim),
    );
    await waitFor(() => settled.length !== 0, "one reclaimer takes the lock");
    await waitFor(() => after >= 3, "the other reclaimer looks again");
    assert.equal(settled.length, 1, "the other reclaimer waits for the holder");
    const winner = await (settled[0] === "first" ? first : second);
    assert.equal(winner?.kind, "compile");
    const winnerToken = fs.readFileSync(path.join(lock, "owner"), "utf8");
    if (winner?.kind === "compile") winner.release();
    const loser = await (settled[0] === "first" ? second : first);
    assert.equal(loser?.kind, "compile", "it takes the lock once released");
    assert.notEqual(
      fs.readFileSync(path.join(lock, "owner"), "utf8"),
      winnerToken,
    );
    if (loser?.kind === "compile") loser.release();
    if (stale?.kind === "compile") stale.release();
    assert.equal(fs.existsSync(lock), false);

    // Locks other processes left. A gone owner's is taken at the first look. Any
    // other is taken only after 15 seconds of silence that the waiter watched:
    // one look counts for a second at most, and a date that is old by the
    // waiter's clock proves nothing (samchon/ttsc#2521). A lock that is never
    // taken is released after 40 looks.
    const elsewhere = ProcessOwner.format({
      hostname: "elsewhere",
      pid: 0x7fffffff,
      scope: "another table",
    });
    const there = `${elsewhere}:there`;
    for (const [label, owner, step, beats, expected] of [
      ["a process that is gone", `${0x7fffffff}:gone`, 0, false, 0],
      ["a process that lives", `${process.pid}:here`, 0, false, 40],
      ["a silent process that lives", `${process.pid}:here`, 1e3, false, 15],
      ["another table, with an old date", there, 0, false, 40],
      ["another table, silent", there, 500, false, 30],
      ["another table, after the waiter slept", there, 3.6e6, false, 15],
      ["another table, renewed", there, 1e3, true, 40],
      ["no process yet", undefined, 0, false, 40],
      ["no process, silent", undefined, 1e3, false, 15],
    ] as const) {
      fs.mkdirSync(lock);
      if (owner !== undefined)
        fs.writeFileSync(path.join(lock, "owner"), owner);
      const old = Date.now() - 48 * 3_600_000;
      fs.utimesSync(lock, new Date(old), new Date(old));
      let looks = 0;
      const holder = await acquire(
        false,
        watching(
          () => step,
          (count) => {
            looks = count;
            const beat = new Date(old + count * 2_000);
            if (count === 40) fs.rmSync(lock, { recursive: true });
            else if (beats) fs.utimesSync(lock, beat, beat);
          },
        ),
      );
      assert.equal(looks, expected, `looks at a lock of ${label}`);
      assert.equal(holder?.kind, "compile", label);
      if (holder?.kind === "compile") holder.release();
      assert.deepEqual(
        fs.readdirSync(store).filter((entry) => entry.includes(".lock")),
        [],
        `${label}: nothing of the lock remains`,
      );
    }

    // A holder was killed while it wrote. One waiter compiles in its place, the
    // other adopts that result, and only the dead writer's part is removed.
    fs.rmSync(publicationFile);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, "owner"), `${0x7fffffff}:killed`);
    const partial = `${publicationFile}.${0x7fffffff}.0.tmp`;
    const writing = `${publicationFile}.${process.pid}.0.tmp`;
    for (const file of [partial, writing]) fs.writeFileSync(file, "{");
    const waiters = [acquire(true), acquire(true)];
    const next = await Promise.race(waiters);
    assert.ok(next?.kind === "compile", "nothing was published to adopt");
    await next.publish(publication("/after-the-death"));
    next.release();
    const answers = await Promise.all(waiters);
    assert.deepEqual(answers.map((claim) => claim?.kind).sort(), [
      "adopt",
      "compile",
    ]);
    for (const claim of answers)
      if (claim?.kind === "adopt")
        assert.equal(
          claim.publication.scratchDirectory,
          path.resolve("/after-the-death"),
        );
    assert.equal(fs.existsSync(lock), false);
    assert.equal(fs.existsSync(partial), false, "the dead writer's part");
    assert.equal(fs.existsSync(writing), true, "a live writer's part stays");
  } finally {
    closing = true;
    for (const holder of holders) holder.release();
    await Promise.allSettled(pending);
    for (const holder of holders) holder.release();
  }
}
