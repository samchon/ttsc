import { TestValidator } from "@nestia/e2e";
import { createMemFS } from "@ttsc/wasm";

import { callMutation, openFd, stat } from "../../internal/callbackFs";

/**
 * Verifies the setters of permissions, owners and times succeed and change
 * nothing.
 *
 * Go's `os.Chmod`, `os.Chown`, `os.Chtimes` and `File.Sync` fail when a
 * callback reports an error, so a program that copies metadata could not run.
 * The stats must then keep telling what MemFS really has.
 *
 * 1. Stat a file, and call each setter by path and by descriptor with values that
 *    differ from the stats.
 * 2. Require a success each time.
 * 3. Stat the file again, and require the same metadata and bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification createMemFS.fs settles fsync, chmod, fchmod, chown, fchown, lchown and utimes, and the unit compares the complete stats and the text around them.
 * @evidence contracts/testing.md#independent-expectations IWasmExecFS documents each of them as a compatibility no-op with fixed modes, synthetic owners and times that follow mutations.
 * @evidence contracts/testing.md#distinguishing-cases Both the path and the descriptor form take a mode, an owner and a time that the file does not have.
 * @evidence contracts/testing.md#execution-ownership The unit drives the authored in-memory filesystem in Node, without a Go program.
 */
export const test_memfs_accepts_metadata_it_does_not_keep =
  async (): Promise<void> => {
    const { fs, writeFile, readFileText } = createMemFS();
    writeFile("/f.txt", "abc");
    const fd = await openFd(fs, "/f.txt", 2);
    const metadata = async () => {
      const { isFile, isDirectory, ...fields } = await stat(fs, "/f.txt");
      return { ...fields, file: isFile(), directory: isDirectory() };
    };
    const before = await metadata();
    for (const run of [
      (cb) => fs.fsync(fd, cb),
      (cb) => fs.chmod("/f.txt", 0o600, cb),
      (cb) => fs.fchmod(fd, 0o600, cb),
      (cb) => fs.chown("/f.txt", 7, 7, cb),
      (cb) => fs.fchown(fd, 7, 7, cb),
      (cb) => fs.lchown("/f.txt", 7, 7, cb),
      (cb) => fs.utimes("/f.txt", 7, 7, cb),
    ] satisfies Parameters<typeof callMutation>[0][])
      await callMutation(run);
    TestValidator.equals("metadata", await metadata(), before);
    TestValidator.equals("text", readFileText("/f.txt"), "abc");
  };
