import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";

/**
 * Make a private directory view for one watcher. Synthetic siblings borrow
 * the real entry's kind and times. The bounded walks never read their bytes.
 * Creating thousands of physical files would dominate the Windows units.
 */
export function crowdDirectory() {
  const crowds = new Map<string, { file: string; names: Set<string> }>();
  const add = (file: string, count: number): void => {
    const base = path.basename(file);
    const extension = base.slice(base.indexOf("."));
    const names = new Set<string>();
    for (let i = 0; i < count; ++i) names.add(`crowd${i}${extension}`);
    crowds.set(path.dirname(file), { file, names });
  };
  const standIn = (file: string): string => {
    const crowd = crowds.get(path.dirname(file));
    return crowd?.names.has(path.basename(file)) ? crowd.file : file;
  };
  const readEntries = (directory: string): fs.Dirent[] => {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const crowd = crowds.get(directory);
    if (crowd === undefined) return entries;
    const base = path.basename(crowd.file);
    const real = entries.find((entry) => entry.name === base);
    if (real !== undefined)
      for (const name of crowd.names)
        entries.push(Object.create(real, { name: { value: name } }));
    return entries;
  };
  return {
    add,
    readEntries,
    standIn,
    snapshots: {
      ...WatchFileSnapshot,
      readEntries,
      entryChangedAt: (file: string) =>
        WatchFileSnapshot.changedAt(
          fs.lstatSync(standIn(file), { bigint: true, throwIfNoEntry: false }),
        ),
      entries: {
        readdir: async (directory: string) => readEntries(directory),
        lstat: (file: string) =>
          fs.promises.lstat(standIn(file), { bigint: true }),
      },
    },
  };
}
