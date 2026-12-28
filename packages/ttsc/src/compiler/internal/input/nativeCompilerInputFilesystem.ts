import fs from "node:fs";
import path from "node:path";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";

/** Native metadata, byte reads and directory entries for compiler input replay. */
export const nativeCompilerInputFilesystem = {
  lstat: (file: string) => fs.lstatSync(file, { bigint: true }),
  stat: fs.statSync,
  readFile: (file: string) => fs.readFileSync(file),
  readdir: (file: string) => fs.readdirSync(file, { withFileTypes: true }),
  readdirRaw: readRawDirectory,
  readlink: (file: string | Buffer) =>
    fs.readlinkSync(file, { encoding: "buffer" }),
  realpath: nativeRealpath,
};

/**
 * Read POSIX names as native bytes, then classify each entry without following
 * links. Node and Bun do not share a byte-name Dirent contract. The iterator
 * keeps only the current entry's metadata alive alongside the names.
 */
function* readRawDirectory(location: string): Iterable<fs.Dirent<Buffer>> {
  const directory = path.resolve(location);
  const prefix = Buffer.from(
    directory.endsWith(path.sep) ? directory : directory + path.sep,
  );
  for (const name of fs.readdirSync(location, { encoding: "buffer" })) {
    const stats = fs.lstatSync(Buffer.concat([prefix, name]));
    yield Object.assign(stats, {
      name,
      parentPath: location,
      path: location,
    });
  }
}
