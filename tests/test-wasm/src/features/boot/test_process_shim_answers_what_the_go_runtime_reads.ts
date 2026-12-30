import { TestValidator } from "@nestia/e2e";

import { createProcessShim } from "../../../../../packages/wasm/src/createProcessShim";

/**
 * Verifies the `process` of a page without one answers each member that the Go
 * runtime reads.
 *
 * 1. Read the identifiers and call every member that has an answer.
 * 2. Change the directory, and require the root of the virtual filesystem still.
 * 3. Call the two members without a meaning in a browser, and require an error.
 *
 * @evidence contracts/testing.md#behavioral-verification createProcessShim is called and every member of its answer is read or called, so a missing member, another identifier or a directory that moved fails.
 * @evidence contracts/testing.md#independent-expectations wasm_exec.js of the Go toolchain installs -1 for every identifier and refuses umask and getgroups; MemFS documents `/` as the root of its tree.
 * @evidence contracts/testing.md#distinguishing-cases Seven constant answers, a call that changes nothing and two that refuse are the three kinds of member.
 * @evidence contracts/testing.md#execution-ownership The unit reads the returned value only. It installs no global, because every case of its worker shares `process`.
 */
export const test_process_shim_answers_what_the_go_runtime_reads = (): void => {
  const shim = createProcessShim() as Record<string, unknown> &
    Record<
      | "getuid"
      | "getgid"
      | "geteuid"
      | "getegid"
      | "getgroups"
      | "umask"
      | "cwd"
      | "chdir",
      (...args: unknown[]) => unknown
    >;
  shim.chdir("/work");
  TestValidator.equals(
    "answers",
    {
      pid: shim.pid,
      ppid: shim.ppid,
      uid: shim.getuid(),
      gid: shim.getgid(),
      euid: shim.geteuid(),
      egid: shim.getegid(),
      cwd: shim.cwd(),
    },
    { pid: -1, ppid: -1, uid: -1, gid: -1, euid: -1, egid: -1, cwd: "/" },
  );
  TestValidator.error("umask", () => shim.umask(0o22));
  TestValidator.error("getgroups", () => shim.getgroups());
};
