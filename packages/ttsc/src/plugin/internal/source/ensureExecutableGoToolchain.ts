import fs from "node:fs";
import path from "node:path";

import { GoSourceInputs } from "./GoSourceInputs";
import { readPosixDirectoryEntries } from "./readPosixDirectoryEntries";

/**
 * Attempt POSIX Go toolchain permission repair before metadata reads.
 *
 * Package managers can drop the execute bit of the bundled Go SDK. For the
 * bundled toolchain (`normalizeBundledPermissions`) the `go` and `gofmt`
 * regular binaries and observed regular files under ordinary `pkg/tool`
 * directories are normalized to `0755`. For a user-selected toolchain, add
 * owner execution only when no execute bit is present. Windows needs no
 * repair.
 *
 * A launcher link can select a regular file. Secondary tools must be ordinary
 * entries below ordinary SDK directories (#3050). A failed repair leaves Go to
 * report any native error when it runs.
 *
 * @evidence contracts/common.md#principled-implementation Regular-file admission precedes chmod and a nonregular main candidate stops SDK repair. The caller's bundled-layout flag selects full normalization; selected files otherwise gain owner execution only when no execute bit exists. This is a path-based attempt, not an immutable ownership or race-free handle certificate.
 * @evidence contracts/common.md#clear-and-simple-design Only the selected launcher follows its final link. One file operation owns both permission policies.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Permission repair serves packaged SDK installation behavior rather than an injected fixture bypass; native errors are tolerated and ordinary Go execution retains its own failure outcome instead of this helper fabricating success.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish owned and selected toolchains and explain the failure boundary rather than promising successful chmod.
 * @evidence contracts/portability.md#os-neutral-implementation Windows bypasses POSIX modes. Byte paths preserve distinct native names even when a directory name is invalid UTF-8.
 * @evidence contracts/performance.md#efficient-algorithms Each visited directory contributes one listing. Ordinary files are checked as they are found. Both policies avoid writes for an unchanged mode.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Permission state must be read on the current installation; no cross-call validity cache is owned here.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The walk holds the listings on its active path and no separate list of files or open descriptors.
 */
export function ensureExecutableGoToolchain(
  goBinary: string,
  normalizeBundledPermissions: boolean,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === "win32" || !path.isAbsolute(goBinary)) return;
  if (!ensureExecutableFile(goBinary, normalizeBundledPermissions, true))
    return;
  const root = GoSourceInputs.inferGoRoot(goBinary);
  if (!root) return;
  const bin = path.dirname(goBinary);
  if (ordinaryDirectory(bin))
    ensureExecutableFile(path.join(bin, "gofmt"), normalizeBundledPermissions);
  const pkg = path.join(root, "pkg");
  const tools = path.join(pkg, "tool");
  if (ordinaryDirectory(pkg) && ordinaryDirectory(tools))
    repairTools(Buffer.from(tools), normalizeBundledPermissions);
}

/** Check the fixed path components that do not come from a typed listing. */
function ordinaryDirectory(directory: string): boolean {
  try {
    return fs.lstatSync(directory).isDirectory();
  } catch {
    return false;
  }
}

/** Follow a final symbolic link only for the selected launcher. */
function ensureExecutableFile(
  file: string | Buffer,
  normalizeBundledPermissions: boolean,
  launcher = false,
): boolean {
  try {
    const stats = launcher ? fs.statSync(file) : fs.lstatSync(file);
    if (!stats.isFile()) return false;
    const mode = stats.mode & 0o7777;
    if (normalizeBundledPermissions) {
      if (mode !== 0o755) fs.chmodSync(file, 0o755);
    } else if ((mode & 0o111) === 0) {
      fs.chmodSync(file, mode | 0o100);
    }
    return true;
  } catch {
    return false;
  }
}

/** Keep the exact bytes whose directory entry supplied the file kind. */
function repairTools(dir: Buffer, owned: boolean): void {
  let entries: ReturnType<typeof readPosixDirectoryEntries>;
  try {
    entries = readPosixDirectoryEntries(dir);
  } catch {
    return;
  }
  const prefix = Buffer.concat([dir, Buffer.from("/")]);
  for (const entry of entries) {
    const file = Buffer.concat([prefix, entry.name]);
    if (entry.isDirectory()) repairTools(file, owned);
    else if (entry.isFile()) ensureExecutableFile(file, owned);
  }
}
