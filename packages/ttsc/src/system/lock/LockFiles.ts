import type fs from "node:fs";

/**
 * The operations of `node:fs` that a directory lock uses.
 *
 * `node:fs` itself is the running one. A caller that wants to know what a lock
 * does when the system refuses a step, or when another process acts between two
 * of them, supplies the same operations with that one replaced.
 *
 * @evidence contracts/common.md#principled-implementation Every step of the lock is a call of one of these, so another process can act before or after each of them and nowhere else.
 * @evidence contracts/common.md#clear-and-simple-design The type picks the members of `node:fs` and declares none of its own.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose names the running value and the reason to supply another one.
 * @evidence contracts/portability.md#os-neutral-implementation The results and error codes are those of Node on the running system.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The lock closes what it opens.
 */
export type LockFiles = Pick<
  typeof fs,
  | "closeSync"
  | "existsSync"
  | "fstatSync"
  | "ftruncateSync"
  | "futimesSync"
  | "lstatSync"
  | "mkdirSync"
  | "openSync"
  | "readFileSync"
  | "readdirSync"
  | "renameSync"
  | "rmSync"
  | "statSync"
  | "writeFileSync"
  | "writeSync"
>;
