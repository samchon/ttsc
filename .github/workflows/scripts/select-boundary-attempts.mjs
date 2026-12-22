import fs from "node:fs";

// Prints, as JSON, the attempt whose receipts count for each boundary cell:
//   node select-boundary-attempts.mjs <artifact folder> <current attempt>
//
// "Re-run failed jobs" repeats only the cells that failed. A cell that passed
// keeps the artifact of its own attempt, so the newest one per cell counts. A
// repeated cell uploads its receipts even when it fails, and those supersede
// the older ones.
const [folder, current] = process.argv.slice(2);
const attempts = {};
for (const name of fs.readdirSync(folder)) {
  const match = /^boundary-observations-(.+)-(\d+)$/.exec(name);
  if (!match) throw new Error(`Unexpected artifact ${name}`);
  const [, cell, text] = match;
  const attempt = Number(text);
  if (attempt > Number(current))
    throw new Error(`Artifact ${name} is newer than attempt ${current}`);
  attempts[cell] = Math.max(attempts[cell] ?? 0, attempt);
}
console.log(JSON.stringify(attempts));
