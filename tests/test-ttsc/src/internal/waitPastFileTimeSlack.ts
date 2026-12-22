import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { changedBeforeRead } from "../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";

/**
 * Wait until a read that starts now takes everything below `root` for written
 * before it.
 *
 * The watch grants a file time the slack of its granularity
 * (samchon/ttsc#2018), so a fixture written just before the first listing looks
 * edited after it. The product's own rule decides: about 100 ms where the
 * filesystem records sub-second times, two seconds where it records whole
 * seconds.
 */
export async function waitPastFileTimeSlack(root: string): Promise<void> {
  const locations = [
    root,
    ...fs
      .readdirSync(root, { encoding: "utf8", recursive: true })
      .map((name) => path.join(root, name)),
  ];
  while (
    !locations.every((location) =>
      changedBeforeRead(
        WatchFileSnapshot.changedAt(WatchFileSnapshot.stat(location)),
        Date.now(),
      ),
    )
  )
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
}
