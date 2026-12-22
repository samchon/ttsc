import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { TestProject } from "./TestProject";

/**
 * Put a temporary directory into `parent` as a process that was killed an hour
 * ago left it.
 *
 * The product names the directory after its owner, and only the owner's pid is
 * replaced here, by one above every system's limit. The next process that
 * allocates in `parent` has to remove it.
 *
 * @param prefix The basename prefix the product allocates with.
 * @param parent An existing directory.
 * @returns The path of the directory, which holds one file.
 * @evidence contracts/common.md#principled-implementation The name comes from the real allocator, so the process table and the layout are the ones a collector reads; only the pid makes the owner an ended one.
 * @evidence contracts/common.md#clear-and-simple-design One function serves every case that checks who collects a parent.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No process is started or killed, and no product function is replaced.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the directory stands for and which fact is changed.
 * @evidence contracts/portability.md#os-neutral-implementation Node creates and dates the directory alike on every system, and no supported system gives out the pid.
 * @evidence contracts/performance.md#efficient-algorithms Two small directories and one file.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every case needs a directory of its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The allocated directory lies in a fixture root the run removes; the abandoned one belongs to the caller's parent.
 */
export function abandonTempDirectory(prefix: string, parent: string): string {
  const own = OwnedTempDirectory.create(
    prefix,
    TestProject.tmpdir("ttsc-abandoned-"),
  );
  const directory = path.join(
    parent,
    path.basename(own).replace(`-p${process.pid}-`, "-p2147483646-"),
  );
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "left"), "left");
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(directory, old, old);
  return directory;
}
