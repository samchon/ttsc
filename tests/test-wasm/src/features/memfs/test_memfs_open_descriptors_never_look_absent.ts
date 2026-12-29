import { TestValidator } from "@nestia/e2e";
import { type IFileStats, createMemFS } from "@ttsc/wasm";

import {
  callMutation,
  expectFsError,
  openFd,
  openResult,
} from "../../internal/callbackFs";

/**
 * Verifies MemFS says `ENOENT` for a path that does not exist, and never for an
 * open descriptor.
 *
 * Go's `os.IsNotExist` reads that code. Reading an open directory reported it,
 * so an existing directory looked absent, and so did the two output streams to
 * `fstat` (samchon/ttsc#3754).
 *
 * 1. Read an open directory, and stat fd 1 and fd 2.
 * 2. Ask for a path that does not exist, and use a descriptor that was closed or
 *    never opened.
 * 3. Give an open file a position and a length that no file has, and require its
 *    text unchanged.
 *
 * @evidence contracts/testing.md#behavioral-verification createMemFS.fs answers open, read, close, fstat, lstat and ftruncate through its callbacks, and the unit compares each error code and the stats of the streams.
 * @evidence contracts/testing.md#independent-expectations POSIX gives EISDIR for reading a directory, EBADF for a descriptor that is not open, EINVAL for a negative offset or length, and ENOENT for a path alone. IWasmExecFS documents the streams as empty files.
 * @evidence contracts/testing.md#distinguishing-cases An open directory, an open stream and an open file contrast with an absent path, a closed descriptor and one that never existed.
 * @evidence contracts/testing.md#execution-ownership The unit drives the authored in-memory filesystem in Node, without a Go program.
 */
export const test_memfs_open_descriptors_never_look_absent =
  async (): Promise<void> => {
    const { fs, mkdirp, writeFile, readFileText } = createMemFS();
    mkdirp("/dir");
    writeFile("/f.txt", "abc");
    const read = (fd: number, position: number | null) =>
      expectFsError((cb) => fs.read(fd, new Uint8Array(1), 0, 1, position, cb));
    const stats = (
      run: (
        cb: (err: NodeJS.ErrnoException | null, stats: IFileStats) => void,
      ) => void,
    ) =>
      new Promise<string>((resolve) =>
        run((err, found) =>
          resolve(err?.code ?? `${found.isFile()} ${found.size}`),
        ),
      );

    const directory = await openFd(fs, "/dir", 0);
    const file = await openFd(fs, "/f.txt", 2);
    const closed = await openFd(fs, "/f.txt", 0);
    await callMutation((cb) => fs.close(closed, cb));
    TestValidator.equals(
      "answers",
      {
        readDirectory: await read(directory, null),
        stdout: await stats((cb) => fs.fstat(1, cb)),
        stderr: await stats((cb) => fs.fstat(2, cb)),
        file: await stats((cb) => fs.fstat(file, cb)),
        lstat: await stats((cb) => fs.lstat("/f.txt", cb)),

        openAbsent: (await openResult(fs, "/none", 0)).code,
        lstatAbsent: await stats((cb) => fs.lstat("/none", cb)),

        closeTwice: await expectFsError((cb) => fs.close(closed, cb)),
        readClosed: await read(closed, null),
        fstatClosed: await stats((cb) => fs.fstat(closed, cb)),
        truncateUnknown: await expectFsError((cb) => fs.ftruncate(999, 0, cb)),

        readBefore: await read(file, -1),
        truncateBelow: await expectFsError((cb) => fs.ftruncate(file, -1, cb)),
        truncateStream: await expectFsError((cb) => fs.ftruncate(1, 0, cb)),
      },
      {
        readDirectory: "EISDIR",
        stdout: "true 0",
        stderr: "true 0",
        file: "true 3",
        lstat: "true 3",

        openAbsent: "ENOENT",
        lstatAbsent: "ENOENT",

        closeTwice: "EBADF",
        readClosed: "EBADF",
        fstatClosed: "EBADF",
        truncateUnknown: "EBADF",

        readBefore: "EINVAL",
        truncateBelow: "EINVAL",
        truncateStream: "EINVAL",
      },
    );
    TestValidator.equals("text", readFileText("/f.txt"), "abc");
  };
