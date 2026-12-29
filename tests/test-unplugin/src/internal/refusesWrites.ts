import fs from "node:fs";

/**
 * Run `action` while the files refuse a write, and restore them.
 *
 * @returns False, without running it, for a user whom no permission stops.
 */
export function refusesWrites(
  files: readonly string[],
  action: () => void,
): boolean {
  if (process.platform !== "win32" && process.getuid?.() === 0) return false;
  for (const file of files) fs.chmodSync(file, 0o444);
  try {
    action();
  } finally {
    for (const file of files) fs.chmodSync(file, 0o600);
  }
  return true;
}
