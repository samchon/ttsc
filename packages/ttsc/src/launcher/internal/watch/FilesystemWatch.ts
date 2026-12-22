import type fs from "node:fs";

import type { DirectoryWatcher } from "./DirectoryWatcher";

/**
 * The part of `fs.watch` the watch set uses: a persistent watch of one path,
 * with its names as text or as bytes. `fs.watch` itself fits it.
 *
 * @evidence contracts/common.md#principled-implementation The signatures are the ones Node documents for a persistent watch, narrowed to the options the callers pass and the lifecycle they own.
 * @evidence contracts/common.md#clear-and-simple-design Two call shapes, one per name encoding, let a caller supply `fs.watch`, a wrapper or a recorder.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The type is an explicit dependency; it authorizes no replacement of the global method.
 * @evidence contracts/common.md#meaningful-documentation The summary states what the narrowed contract keeps.
 * @evidence contracts/portability.md#os-neutral-implementation Paths and names keep Node's native representation, bytes included.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration holds no runtime resource.
 */
export type FilesystemWatch = ((
  location: fs.PathLike,
  options: { persistent: true; recursive?: boolean },
  listener: (event: string, filename: string | null) => void,
) => DirectoryWatcher) &
  ((
    location: fs.PathLike,
    options: { encoding: "buffer"; persistent: true },
    listener: (event: string, filename: Buffer | null) => void,
  ) => DirectoryWatcher);
