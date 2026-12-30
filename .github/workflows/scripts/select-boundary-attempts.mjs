import fs from "node:fs";

import { isMainModule } from "./is-main-module.mjs";

/**
 * Choose the attempt whose receipts count for each boundary cell.
 *
 * "Re-run failed jobs" repeats only the cells that failed. A cell that passed
 * keeps the artifact of its own attempt, so the newest one per cell counts. A
 * repeated cell uploads its receipts even when it fails, and those supersede
 * the older ones.
 */
export function selectBoundaryAttempts(artifacts, current) {
  const attempts = {};
  for (const name of artifacts) {
    const match = /^boundary-observations-(.+)-(\d+)$/.exec(name);
    if (!match) throw new Error(`Unexpected artifact ${name}`);
    const [, cell, text] = match;
    const attempt = Number(text);
    if (attempt > current)
      throw new Error(`Artifact ${name} is newer than attempt ${current}`);
    attempts[cell] = Math.max(attempts[cell] ?? 0, attempt);
  }
  return attempts;
}

// Prints them as JSON:
//   node select-boundary-attempts.mjs <artifact folder> <current attempt>
if (isMainModule(import.meta.url, process.argv[1], import.meta.main)) {
  const [folder, current] = process.argv.slice(2);
  console.log(
    JSON.stringify(
      selectBoundaryAttempts(fs.readdirSync(folder), Number(current)),
    ),
  );
}
