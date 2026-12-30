import fs from "node:fs";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../internal/OwnedSynchronousProcess";
import { OwnedTempDirectory } from "../../internal/OwnedTempDirectory";
import { createProjectTempDirectory } from "../../internal/createProjectTempDirectory";
import { systemTempOutsideProject } from "../../internal/systemTempOutsideProject";
import { SourceBuildCacheLayout } from "../../plugin/internal/source/SourceBuildCacheLayout";
import { selectedRecordIdentityTempParent } from "../../plugin/internal/source/selectedRecordIdentityTempParent";
import type { CapturedProcessOutput } from "./CapturedProcessOutput";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";

/**
 * Acquire two private files and descriptors for a child's output.
 *
 * File descriptors avoid spawnSync's piped maxBuffer ceiling. Reading after
 * exit still allocates complete output and is subject to filesystem, Buffer and
 * string limits; file capture does not make output unbounded.
 *
 * The directory is per-call, so ordinary concurrent captures use separate
 * destinations. A descriptor child with a selected record root captures below
 * its existing identities directory, keeping a project-root TEMP from changing
 * the missing-input proof during evaluation. A source-plugin build can instead
 * supply its own capture directory inside its held cache lock. Other callers
 * use system temp outside project boundaries. A refused descriptor record
 * parent falls back to system temp, while a lock-owned directory must succeed.
 * A null project root identifies a command that reads no project. Marked
 * project directories are still excluded from system temp selection.
 *
 * Read each stream from its original descriptor after the child exits. A
 * replacement lock can give the same names to another builder (#3365). Disposal
 * attempts to close both descriptors. It skips removal if the directory
 * identity has changed. A moved directory can remain. This assumes cooperative
 * access during setup and between the identity check and removal. The caller
 * must dispose the capture even if a read fails.
 *
 * @evidence contracts/common.md#principled-implementation An explicit directory has no fallback. An automatic record directory can fall back to system temp. Positional reads start at zero on the original handles even when child writes advanced their offsets. A short stream fails the read.
 * @evidence contracts/common.md#clear-and-simple-design One capture owns two descriptors and their private directory. The shared record-parent selector checks the descriptor's existing cache before allocation; acquisition rollback and disposal share cleanup helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported Node filesystem and descriptor APIs capture diagnostics without foreign mutation, expected-output substitution or an arbitrary output ceiling; an absent or invalid private root does not invent a cache.
 * @evidence contracts/common.md#meaningful-documentation Separate purpose, placement, limits and ownership paragraphs explain the descriptor-only placement and actual failure effects rather than claiming unlimited output.
 * @evidence contracts/portability.md#os-neutral-implementation The selector checks native paths. Cleanup assumes stable device and inode pairs across renames and skips links. Inherited handles can delay removal on Windows.
 * @evidence contracts/performance.md#efficient-algorithms Parent qualification inspects candidate ancestors. Two directory observations guard cleanup. Each stream needs a size query and O(B) time and space for B bytes and optional decoding, without reopening the file.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each child requires independent effectful output destinations; sharing prior captures would mix bytes and ownership rather than reuse equivalent work.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources One accepted directory and two descriptors transfer to the capture until disposal. Acquisition rollback/disposal attempt close/removal; errors are suppressed, so closure and file reclamation can remain unconfirmed. Disposal marks itself consumed before cleanup and does not retry; caller-reachable capture closures retain path/state references until discarded. Output bytes are uncapped here.
 */
export function captureProcessOutput(
  env: NodeJS.ProcessEnv = process.env,
  ownedDirectory?: string,
  projectRoot: string | null = process.cwd(),
  additionalProjectRoots: readonly string[] = [],
): CapturedProcessOutput {
  if (ownedDirectory !== undefined) {
    fs.mkdirSync(ownedDirectory);
    return openCapture(ownedDirectory);
  }
  const recordRoot =
    env.TTSC_PLUGIN_DESCRIPTOR_LOAD === "1"
      ? SidecarEnvironment.read(env, "TTSC_PLUGIN_RECORD_ROOT")
      : undefined;
  const recordParent = selectedRecordIdentityTempParent(recordRoot, [
    ...OwnedSynchronousProcess.additionalProjectRoots(),
    ...additionalProjectRoots,
    ...(projectRoot === null
      ? []
      : [
          projectRoot,
          ...systemTempOutsideProject.invocationRoot(process.cwd()),
        ]),
  ]);
  const prefix = "ttsc-spawn-";
  if (recordParent !== undefined) {
    try {
      return openCapture(OwnedTempDirectory.create(prefix, recordParent));
    } catch (error) {
      if (!SourceBuildCacheLayout.refusesDefaultPath(error)) throw error;
    }
  }
  return openCapture(
    createProjectTempDirectory(
      prefix,
      projectRoot ?? undefined,
      additionalProjectRoots,
    ),
  );
}

/** Open the output files and take responsibility for the acquired directory. */
function openCapture(directory: string): CapturedProcessOutput {
  const owner = fs.lstatSync(directory, { bigint: true });
  if (!owner.isDirectory())
    throw new Error(`ttsc: invalid capture directory: ${directory}`);
  const stdoutPath = path.join(directory, "stdout");
  const stderrPath = path.join(directory, "stderr");
  let stdoutFd: number;
  try {
    stdoutFd = fs.openSync(stdoutPath, "wx+");
  } catch (error) {
    removeQuietly(directory, owner);
    throw error;
  }
  let stderrFd: number;
  try {
    stderrFd = fs.openSync(stderrPath, "wx+");
  } catch (error) {
    // The first descriptor and the directory are already live. Nothing else
    // will receive a disposer, so cleanup is attempted here rather than left for a
    // caller that never received a handle to dispose.
    closeQuietly(stdoutFd);
    removeQuietly(directory, owner);
    throw error;
  }
  let disposed = false;
  return {
    dispose(): void {
      if (disposed) return;
      disposed = true;
      closeQuietly(stdoutFd);
      closeQuietly(stderrFd);
      removeQuietly(directory, owner);
    },
    read(stream, encoding): string | Buffer {
      if (disposed) throw new Error("ttsc: capture already disposed");
      const fd = stream === "stdout" ? stdoutFd : stderrFd;
      const raw = Buffer.allocUnsafe(fs.fstatSync(fd).size);
      for (let offset = 0; offset < raw.length; ) {
        const count = fs.readSync(fd, raw, offset, raw.length - offset, offset);
        if (count === 0) throw new Error(`ttsc: incomplete ${stream} capture`);
        offset += count;
      }
      return encoding === "buffer" ? raw : raw.toString(encoding ?? "utf8");
    },
    stderrFd,
    stderrPath,
    stdoutFd,
    stdoutPath,
  };
}

/** Attempt closure without replacing the acquisition or process outcome. */
function closeQuietly(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
    // Cleanup remains best effort, including descriptors closed by the host.
  }
}

/**
 * Remove the capture directory without letting cleanup replace a result.
 *
 * Check the directory after closing the files. A grandchild can still hold an
 * inherited handle and prevent removal on Windows.
 */
function removeQuietly(directory: string, owner: fs.BigIntStats): void {
  OwnedTempDirectory.forget(directory);
  try {
    const live = fs.lstatSync(directory, { bigint: true });
    if (!live.isDirectory() || live.dev !== owner.dev || live.ino !== owner.ino)
      return;
    fs.rmSync(directory, { force: true, recursive: true });
  } catch {
    // Best effort.
  }
}
