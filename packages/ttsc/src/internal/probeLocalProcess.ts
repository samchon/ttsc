import fs from "node:fs";

/**
 * Observe whether process `pid` on this host is still running.
 *
 * Signal zero answers whether the kernel still holds a process with that id.
 * Only `ESRCH` proves absence; `EPERM` and other failures remain unknown. On
 * Linux the kernel can also still name a zombie: a process that has exited and
 * holds its id only until its parent collects its status. A parent that never
 * collects, such as a container's PID 1 that is not an init or a subreaper that
 * collects only when its own command ends, keeps the zombie indefinitely, so
 * its `/proc` record reports it absent too. A leader whose own thread exited
 * also reads as a zombie while its other threads run, so the zombie must be the
 * process's last thread. Its id cannot be reused while the zombie holds it, so
 * this never names a live process absent. An absent answer carries its
 * evidence: ESRCH, the /proc read's code when collection raced it, or the
 * zombie's state, so a diagnostic reader can check which one held.
 *
 * On Linux an answer other than absent also says when the process started,
 * which tells it from a later process with the same id. That includes a process
 * of another user, which refuses the signal with `EPERM`.
 *
 * @param pid The process id.
 * @param kernel What the system answers: signal zero, which throws when it is
 *   refused, and the text of the `/proc` stat record where the platform has
 *   one.
 * @evidence contracts/common.md#principled-implementation ESRCH, or a Linux /proc state of zombie or dead with no other thread, proves the process exited; success with any other state is presence, and every other failure stays unknown.
 * @evidence contracts/common.md#clear-and-simple-design One probe gives the ttsx run, dependency-lock and plugin-lock owners the same exit decision, and one kernel record carries the state, the thread count and the start time.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The native signal-zero probe and the kernel's own process record decide; no PID list, timeout or error-to-absent fallback substitutes for them.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs explain why a zombie answers signal zero, which parents leave one behind, why a zombie leader with running threads is not one, why its id cannot name a live process and what the start time is for.
 * @evidence contracts/portability.md#os-neutral-implementation Node's signal-zero probe works on every platform; only Linux exposes zombies and start times through /proc, and elsewhere the probe's answer stands.
 * @evidence contracts/performance.md#efficient-algorithms One syscall, plus one small /proc read on Linux when the process exists.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Process state is a current observation and is never cached as proof for a later decision.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The probe retains no handle; the record's text becomes reclaimable on return.
 */
export function probeLocalProcess(
  pid: number,
  kernel: {
    signal: (pid: number) => void;
    record?: (pid: number) => string;
  } = KERNEL,
): {
  result: "present" | "absent" | "unknown";
  errorCode?: string;

  /** The Linux /proc state that proved an exited process absent. */
  state?: string;

  /** When a Linux process started, in clock ticks since the boot. */
  start?: string;
} {
  const signalled: { result: "present" | "unknown"; errorCode?: string } = {
    result: "present",
  };
  try {
    kernel.signal(pid);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ESRCH") return { result: "absent", errorCode: code };
    signalled.result = "unknown";
    signalled.errorCode = code;
    if (code !== "EPERM") return signalled;
  }
  if (kernel.record === undefined) return signalled;
  let record: string;
  try {
    record = kernel.record(pid);
  } catch (error) {
    // The record of another user's process can be hidden from this one.
    if (signalled.result === "unknown") return signalled;
    const code = (error as NodeJS.ErrnoException | null)?.code;
    // The process was collected between the probe and the read.
    if (code === "ENOENT" || code === "ESRCH")
      return { result: "absent", errorCode: code };
    return { result: "unknown", errorCode: code };
  }
  // The command name in parentheses can hold spaces and parentheses itself, so
  // the fields are counted from its end, where the third of proc_pid_stat(5)
  // follows: the state, then the threads (20th) and the start time (22nd).
  const fields = record.slice(record.lastIndexOf(")") + 2).split(" ");
  const state = fields[0];
  const start = fields[19];
  // A leader whose own thread exited reads as a zombie while its other threads
  // still run; only a zombie that is the process's last thread has exited. The
  // state travels with an absent answer: signal zero succeeded, so it is the
  // only evidence of the exit a diagnostic reader can check.
  if ((state === "Z" || state === "X") && fields[17] === "1")
    return { result: "absent", state };
  return start === undefined ? signalled : { ...signalled, start };
}

/** The running system's own answers. */
const KERNEL = {
  signal: (pid: number): void => void process.kill(pid, 0),
  record:
    process.platform === "linux"
      ? (pid: number): string => fs.readFileSync(`/proc/${pid}/stat`, "utf8")
      : undefined,
};
