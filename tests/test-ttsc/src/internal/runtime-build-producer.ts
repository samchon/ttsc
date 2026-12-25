import fs from "node:fs";
import path from "node:path";
import { parentPort } from "node:worker_threads";

import { RuntimeBuildCache } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";

/** One run of a build request, held open by the gate files its test writes. */
export interface IRuntimeBuildJob {
  root: string;
  role: string;
  mode: "defer" | "park" | "parkIn";

  /** The build fails, as a project with a type error does. */
  fail: boolean;

  /** A store limit below the build's output, as an oversized project has. */
  maxBytes: number | undefined;
}

/** What the run returned: whether it built, and whose bytes it serves. */
export interface IRuntimeBuildReport {
  built: boolean;
  status: number;
  text: string;

  /** How many threads the run started. */
  threads: number;
}

let threads = 0;
process.on("worker", () => void ++threads);

// A run waits for another one synchronously, so each needs its own thread. The
// thread outlives its run: the next job reuses the loaded modules.
parentPort?.on("message", async (job: IRuntimeBuildJob) => {
  try {
    parentPort!.postMessage(await perform(job));
  } catch (error) {
    parentPort!.postMessage(error);
  }
});

async function perform(job: IRuntimeBuildJob): Promise<IRuntimeBuildReport> {
  const mark = (name: string): void =>
    fs.writeFileSync(path.join(job.root, `${job.role}-${name}`), "");
  const wait = (name: string): void => {
    const gate = path.join(job.root, `${job.role}-${name}`);
    const cell = new Int32Array(new SharedArrayBuffer(4));
    while (!fs.existsSync(gate)) Atomics.wait(cell, 0, 0, 1);
  };
  const run = path.join(job.root, job.role);
  const emitDir = path.join(run, "emit");
  fs.mkdirSync(emitDir, { recursive: true });
  let publication: RuntimeBuildCache.Publication | undefined;
  let built = false;
  threads = 0;
  const observed = <T extends object>(fresh: T) =>
    ({ ...fresh, compilerObservations: { disk: {} } }) as never;
  const result = RuntimeBuildCache.run({
    directory: path.join(job.root, "store"),
    emitDir,
    maxBytes: job.maxBytes,
    admit: () => true,
    identity: () => "shared",
    replay: (stored) =>
      stored.compilerObservations?.disk === undefined ? "disk" : undefined,
    record: observed,
    parked: () => ({}),
    recordParked: observed,
    defer:
      job.mode === "parkIn"
        ? undefined
        : (deferred) => {
            publication = deferred;
          },
    parkIn: job.mode === "parkIn" ? run : undefined,
    build: () => {
      built = true;
      mark("building");
      wait("finish");
      if (job.fail)
        return { status: 1, diagnostics: [], stdout: "", stderr: "failed" };
      const output = path.join(emitDir, "main.js");
      fs.writeFileSync(output, `built by ${job.role}`);
      return {
        status: 0,
        diagnostics: [],
        stdout: "",
        stderr: "",
        emittedSources: { [output]: [path.join(job.root, "main.ts")] },
      };
    },
  });
  // The store returned; a deferred publication has not started.
  mark("returned");
  const [served] = Object.keys(result.emittedSources ?? {});
  const text = served === undefined ? "" : fs.readFileSync(served, "utf8");
  if (job.mode === "park") publication?.park();
  else if (publication !== undefined) {
    wait("publish");
    for (;;) {
      const progress = publication.step();
      if (progress === true) break;
      if (progress !== false) await progress;
    }
  }
  // Node reports a thread one turn after its start.
  await new Promise((resolve) => setImmediate(resolve));
  return { built, text, status: result.status, threads };
}
