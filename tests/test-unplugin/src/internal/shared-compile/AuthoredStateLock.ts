import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DirectoryLock } from "ttsc/internal/lock";

/** What a case does to the lock of a state in the place of another worker. */
export namespace AuthoredStateLock {
  /** A pid that no system gives to a process. */
  export const ABSENT_PID = 0x7fffffff;

  /** The generation that holds the lock, or nothing. */
  export function holder(directory: string): string | undefined {
    const file = path.join(directory, "current", "generation");
    return fs.existsSync(file)
      ? fs.readFileSync(file, "utf8").trim()
      : undefined;
  }

  /** The file whose date shows the last sign of life of the holder. */
  export function sign(directory: string): string {
    return path.join(directory, `holder-${holder(directory)}`);
  }

  /** Change members of the record that names the holder. */
  export function rewrite(
    directory: string,
    members: Record<string, unknown>,
  ): void {
    const file = path.join(directory, "current", "owner.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as object;
    fs.writeFileSync(file, JSON.stringify({ ...record, ...members }));
  }

  /** Take the lock from its holder, and return the new generation. */
  export function succeed(directory: string): string {
    const lock = open(directory);
    const former = holder(directory);
    if (former !== undefined) assert.equal(lock.reclaim(former), "retired");
    const lease = lock.acquire();
    if (typeof lease === "string") assert.fail(`the lock is ${lease}`);
    return lease.generation;
  }

  /** Free the lock and remove its directory, as its holder does. */
  export function free(directory: string): void {
    const lock = open(directory);
    const generation = holder(directory);
    assert.ok(generation !== undefined, "somebody holds the lock");
    assert.equal(lock.release({ generation }), true);
    lock.remove();
  }
}

/** The lock as another worker sees it, which shows no signs of its own. */
function open(directory: string): DirectoryLock {
  return new DirectoryLock(directory, {
    contention: "report",
    label: "authored lock",
    system: { repeat: () => () => undefined },
  });
}
