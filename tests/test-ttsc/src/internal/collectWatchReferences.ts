import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/**
 * Leave the job that took weak references before asking V8 to collect their
 * targets. The flag exposes the collector in a new context without a child.
 */
export async function collectWatchReferences(): Promise<void> {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  await setImmediate();
  collect();
}
