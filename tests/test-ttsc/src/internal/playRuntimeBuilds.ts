import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { workerModuleUrl } from "../../../../packages/ttsc/src/internal/workerModuleUrl";
import { ttsxLock } from "../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";
import { waitFor } from "../../../utils/src/internal/waitFor";
import type {
  IRuntimeBuildJob,
  IRuntimeBuildReport,
} from "./runtime-build-producer";

/** The runs of one build request, and what their store shows. */
export interface IRuntimeBuildScenario {
  start(
    role: string,
    mode: IRuntimeBuildJob["mode"],
    options?: { fail?: boolean; maxBytes?: number },
  ): Promise<IRuntimeBuildReport>;
  open(...gates: string[]): void;
  has(name: string): boolean;
  wait(predicate: () => boolean, label: string): Promise<void>;
  held(): boolean;
  /** The lock of the request, once a run took it. */
  lock(): ReturnType<typeof ttsxLock>;
  waiting(count?: number): boolean;
  records(): number;
  requests(role: string): number;
}

/**
 * Play scenarios of concurrent runs of one build request.
 *
 * Three threads serve every scenario in turn and start no process. Gate files
 * hold the build and the publication of a run open, so the test orders the runs
 * itself. Every gate of a scenario is opened before the next one starts and
 * before the threads are ended. Each scenario runs, also after a failed one.
 *
 * @param message What the failures of several scenarios are reported under.
 * @param body Plays the scenarios, each under its name in a store of its own.
 */
export async function playRuntimeBuilds(
  message: string,
  body: (
    scenario: (
      name: string,
      play: (context: IRuntimeBuildScenario) => Promise<void>,
    ) => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  const actor = workerModuleUrl(
    fileURLToPath(new URL("./runtime-build-producer.ts", import.meta.url)),
  );
  const workers = new Map(
    ["a", "b", "c"].map((role) => {
      const worker = new Worker(actor);
      const ended = new AbortController();
      worker.once("error", (error) => ended.abort(error));
      worker.once("exit", (code) =>
        ended.abort(new Error(`worker ${role} exited with code ${code}`)),
      );
      return [role, { worker, signal: ended.signal }] as const;
    }),
  );
  const perform = async (
    play: (context: IRuntimeBuildScenario) => Promise<void>,
  ): Promise<void> => {
    const root = TestProject.tmpdir("ttsx-admission-");
    const store = path.join(root, "store");
    const reports: Promise<IRuntimeBuildReport>[] = [];
    const failed = new AbortController();
    const locked = (...names: string[]): string | undefined => {
      const lock = fs.existsSync(store)
        ? fs.readdirSync(store).find((entry) => entry.endsWith(".lock"))
        : undefined;
      return lock === undefined ? undefined : path.join(store, lock, ...names);
    };
    const open = (...gates: string[]): void => {
      for (const gate of gates) fs.writeFileSync(path.join(root, gate), "");
    };
    try {
      await play({
        start: (role, mode, options = {}) => {
          // The seed ends before any other run starts.
          const { worker, signal } = workers.get(role === "seed" ? "c" : role)!;
          const report = once(worker, "message", { signal }).then(
            ([message]): IRuntimeBuildReport => {
              if (message instanceof Error) throw message;
              return message;
            },
          );
          report.catch((error) => failed.abort(error));
          reports.push(report);
          const job: IRuntimeBuildJob = {
            root,
            role,
            mode,
            fail: options.fail === true,
            maxBytes: options.maxBytes,
          };
          worker.postMessage(job);
          return report;
        },
        has: (name) => fs.existsSync(path.join(root, name)),
        open,
        wait: (predicate, label) =>
          waitFor(predicate, label, { signal: failed.signal, turns: 300 }),
        held: () => {
          const current = locked("current");
          return current !== undefined && fs.existsSync(current);
        },
        lock: () => ttsxLock(locked()!),
        waiting: (count = 1) => {
          const waiters = locked("current", "waiters");
          if (waiters === undefined) return false;
          try {
            return fs.readdirSync(waiters).length >= count;
          } catch {
            return false;
          }
        },
        records: () =>
          fs
            .readdirSync(store)
            .filter(
              (entry) =>
                entry.endsWith(".json") && !entry.endsWith(".moved.json"),
            ).length,
        requests: (role) =>
          fs
            .readdirSync(path.join(root, role))
            .filter((name) => name !== "emit").length,
      });
    } finally {
      for (const role of ["a", "b", "c", "seed"])
        open(`${role}-finish`, `${role}-publish`);
      await Promise.allSettled(reports);
    }
  };

  const ledger = new TestFailureLedger();
  await ledger.run(
    () => body((name, play) => ledger.rowAsync(name, () => perform(play))),
    [
      async () => {
        await Promise.all(
          [...workers.values()].map(({ worker }) => worker.terminate()),
        );
      },
    ],
    message,
  );
}

/**
 * The report of a run that built its own bytes.
 *
 * It started no thread: one that renewed the lock during a compile took about
 * 14 MiB of every run (samchon/ttsc#2896).
 */
export function built(role: string): IRuntimeBuildReport {
  return { built: true, text: `built by ${role}`, status: 0, threads: 0 };
}

/** The report of a run that serves what another run built. */
export function reused(role: string): IRuntimeBuildReport {
  return { ...built(role), built: false };
}
