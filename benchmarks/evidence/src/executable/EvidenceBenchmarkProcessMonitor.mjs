import { spawnSync } from "node:child_process";
import fs from "node:fs";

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

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const terminate = () => {
  if (process.platform === "win32")
    spawnSync("taskkill.exe", ["/pid", String(targetPid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  else {
    try {
      process.kill(-targetPid, "SIGKILL");
    } catch {
      try {
        process.kill(targetPid, "SIGKILL");
      } catch {
        // The target exited while its owner was being checked.
      }
    }
  }
};

const watch = new EvidenceBenchmarkProcessWatch(copies, {
  ownerRuns: () => alive(ownerPid),
  targetRuns: () => alive(targetPid),
  endTarget: terminate,
  exists: fs.existsSync,
  remove: (copy) =>
    fs.rmSync(copy, { force: true, maxRetries: 10, recursive: true }),
});
const interval = setInterval(() => {
  if (watch.check()) clearInterval(interval);
}, 1_000);
