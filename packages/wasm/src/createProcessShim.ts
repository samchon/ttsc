/**
 * Minimal `process` shim required by `wasm_exec.js` in non-Node environments.
 *
 * Go's js/wasm bridge reads `process.pid`, `process.ppid`, and calls
 * `process.cwd()`. `getuid`/`getgid` and friends return `-1` (root-less).
 * `umask` and `getgroups` are never exercised by the compiler but are included
 * for completeness so unexpected calls surface as clear errors.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The members are the ones wasm_exec.js installs itself when a page has no
 *   process, except for a working directory that MemFS can answer.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One literal holds the whole shim, and bootTtsc alone decides when it stands
 *   in for a missing global.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   A call without a meaning in a browser throws instead of answering a made-up
 *   mask or group list.
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc names the reader of each member and why two of them throw.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources createProcessShim returns a value to its caller and retains nothing.
 * @evidenceExclude contracts/performance.md#efficient-algorithms createProcessShim returns constants and chooses no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work createProcessShim runs once for a boot and repeats no computation.
 */
export function createProcessShim(): Record<string, unknown> {
  return {
    getuid: () => -1,
    getgid: () => -1,
    geteuid: () => -1,
    getegid: () => -1,
    getgroups: () => {
      throw new Error("not implemented");
    },
    pid: -1,
    ppid: -1,
    umask: () => {
      throw new Error("not implemented");
    },
    cwd: () => "/",
    chdir: () => {
      /* no-op; the workspace lives inside the MemFS */
    },
  };
}
