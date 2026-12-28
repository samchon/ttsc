import fs from "node:fs";
import { ProcessTree, probeLocalProcess } from "ttsc/internal/process";

import { EvidenceBenchmarkProcessWatch } from "../EvidenceBenchmarkProcessWatch.mjs";

const [ownerText, targetText, ...copies] = process.argv.slice(2);
const ownerPid = Number(ownerText);
const targetPid = Number(targetText);

if (
  !Number.isSafeInteger(ownerPid) ||
  ownerPid <= 0 ||
  !Number.isSafeInteger(targetPid) ||
  targetPid <= 0
)
  process.exit(2);

const runs = (pid) =>
  EvidenceBenchmarkProcessWatch.runs(probeLocalProcess(pid));

const watch = new EvidenceBenchmarkProcessWatch(copies, {
  ownerRuns: () => runs(ownerPid),
  targetRuns: () => runs(targetPid),
  // The runner started the target as the leader of a group of its own.
  endTarget: () =>
    void ProcessTree.end({
      pid: targetPid,
      running: true,
      signal: (signal) => {
        try {
          process.kill(targetPid, signal);
        } catch {
          // The next look tells whether the target still runs.
        }
      },
    }),
  exists: fs.existsSync,
  remove: (copy) =>
    fs.rmSync(copy, { force: true, maxRetries: 10, recursive: true }),
});
const interval = setInterval(() => {
  if (watch.check()) clearInterval(interval);
}, 1_000);
