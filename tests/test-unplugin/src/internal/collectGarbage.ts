import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/**
 * Collect garbage until `done` holds, at most eight times, and return its last
 * answer.
 *
 * V8 offers its collector to contexts created after the flag is set, so a unit
 * case needs no `--expose-gc` child, whose module loading took seconds. A
 * dereferenced target stays alive until its job ends, and finalizers run in a
 * later job, so each collection has a job of its own.
 */
export async function collectGarbage(done: () => boolean): Promise<boolean> {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  for (let pass = 0; pass < 8; ++pass) {
    await setImmediate();
    if (done()) return true;
    await setImmediate();
    collect();
  }
  await setImmediate();
  return done();
}
