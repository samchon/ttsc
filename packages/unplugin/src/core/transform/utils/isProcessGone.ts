import fs from "node:fs";

/**
 * Whether no process with this id runs on this machine.
 *
 * Locks, partial writes, probe directories and sessions name their owner by its
 * id, and what a gone owner left behind is reclaimed. A wrong `true` takes a
 * live owner's storage, so every answer but a definite one counts as running:
 * an id that is no positive integer, a refused signal and an unreadable
 * status.
 *
 * Signal zero still reaches a Linux zombie, a process that has exited and only
 * waits for its parent to collect it. A parent that never collects, such as a
 * container's PID 1 that is not an init, keeps it indefinitely. `/proc` marks
 * it dead once it is the process's last thread. A leader whose own thread
 * exited also reads as a zombie while its other threads run. A zombie keeps its
 * id until collected, so it is never mistaken for a live process.
 *
 * @param pid The recorded process id.
 * @param host The system that answers, this one when omitted.
 * @evidence contracts/common.md#principled-implementation ESRCH, or the kernel's own status of zombie or dead with no other thread, establishes the exit. Every other answer leaves the owner alive.
 * @evidence contracts/common.md#clear-and-simple-design One predicate serves the shared compile store, the session owners, the watch probes and Metro's snapshot lock.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No PID list, timeout or error-to-exited fallback substitutes for a definite answer.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state which error is harmful, why signal zero misses a zombie and why its id cannot name a live process.
 * @evidence contracts/portability.md#os-neutral-implementation Signal zero works on every platform. Only Linux exposes a status, and the other platforms keep the signal's answer.
 * @evidence contracts/performance.md#efficient-algorithms One signal, and one small /proc read on Linux.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Process state is a current observation and is never cached.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The probe retains no handle.
 */
export function isProcessGone(
  pid: number,
  host: {
    platform: NodeJS.Platform;
    /** Send signal zero, throwing the system's error. */
    signal: (pid: number) => void;
    /** Text of the process's `/proc` status, throwing where there is none. */
    status: (pid: number) => string;
  } = HOST,
): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    host.signal(pid);
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ESRCH";
  }
  if (host.platform !== "linux") return false;
  let status: string;
  try {
    status = host.status(pid);
  } catch {
    return false;
  }
  const state = /^State:\s*(\S)/m.exec(status)?.[1];
  const threads = /^Threads:\s*(\d+)/m.exec(status)?.[1];
  return (state === "Z" || state === "X") && threads === "1";
}

const HOST = {
  platform: process.platform,
  signal: (pid: number): void => {
    process.kill(pid, 0);
  },
  status: (pid: number): string =>
    fs.readFileSync(`/proc/${pid}/status`, "utf8"),
};
