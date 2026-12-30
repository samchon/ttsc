import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { DirectoryLock } from "../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../packages/ttsc/src/system/lock/LockFiles";

/** What a case does to a directory lock in the place of another process. */
export namespace AuthoredLock {
  /** A pid that no system gives to a process. */
  export const ABSENT_PID = 2_147_483_646;

  /** Take a lock that is free. */
  export function acquire(lock: DirectoryLock): DirectoryLock.Lease {
    const lease = lock.acquire();
    if (typeof lease === "string") assert.fail(`the lock is ${lease}`);
    return lease;
  }

  /** Change members of the owner record of the held generation. */
  export function rewriteOwner(
    lock: DirectoryLock,
    members: Record<string, unknown>,
  ): void {
    const file = path.join(lock.directory, "current", "owner.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as object;
    fs.writeFileSync(file, JSON.stringify({ ...record, ...members }));
  }

  /** Leave a free lock as a killed holder does, and name its generation. */
  export function abandon(lock: DirectoryLock): string {
    const { generation } = acquire(lock);
    rewriteOwner(lock, { pid: ABSENT_PID });
    return generation;
  }

  /** The generation that holds a lock and may live, or nothing. */
  export function holder(lock: DirectoryLock): string | undefined {
    const seen = lock.inspect();
    return seen.state === "active" ? seen.generation : undefined;
  }

  /** The operations of the running system, with some of them changed. */
  export function files(changes: Partial<LockFiles>): LockFiles {
    return { ...fs, ...changes };
  }

  /** An error as Node reports a refused operation. */
  export function refusal(code: string): NodeJS.ErrnoException {
    return Object.assign(new Error(`${code}: authored refusal`), { code });
  }
}
