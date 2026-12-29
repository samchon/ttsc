import crypto from "node:crypto";
import fs from "node:fs";

import type { WatchFileSnapshot } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";

/** A file with the stamp and the change time a watch must report for it. */
export interface IStampedFile {
  file: string;
  stamp: WatchFileSnapshot.Stamp;
  time: number | undefined;
}

/**
 * Write a file and derive its stamp from its native metadata and the authored
 * bytes, without the reader under test.
 */
export function writeStampedFile(file: string, bytes: string): IStampedFile {
  fs.writeFileSync(file, bytes);
  const stat = fs.statSync(file, { bigint: true });
  return {
    file,
    stamp: {
      content: `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`,
      owner: `${stat.dev}:${stat.ino}`,
      fingerprint: crypto.createHash("sha256").update(bytes).digest("hex"),
    },
    time:
      Number(
        (stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs) / 1000n,
      ) / 1000,
  };
}
