import fs from "node:fs";
import path from "node:path";
import { threadId } from "node:worker_threads";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { filesystemClockReferences } from "./filesystemClockReferences";
import { filesystemListingDevices } from "./filesystemListingDevices";
import { projectClockDirectory } from "./projectClockDirectory";

/**
 * Replace every prior clock proof with one reference minted by a fresh write.
 *
 * The reference directory is storage the adapter already owns, deliberately
 * outside the project root, so stamping a probe file there produces a
 * freshly-minted "now" without touching the user's project — the analogue of
 * git writing its index. The probe is observed through the cache-owned
 * operations and keyed by the device those operations report, so it only ever
 * separates stamps on the filesystem that actually minted it. When the observed
 * filesystem cannot see the probe at all, nothing is proven and content
 * comparison continues. The write uses the native host filesystem; the supplied
 * observing view must coherently observe that probe for its metadata to
 * represent this mint. This function does not independently certify equivalence
 * of a replaced view.
 *
 * When the project lies on another device, a second reference is minted in the
 * installation's private directory (`projectClockDirectory`), the one place
 * inside a project ttsc may write. Without it, every delivery read the content
 * of each input no notification covers (samchon/ttsc#1972). A project without
 * an installation keeps content comparison, as does an input on a third
 * device.
 *
 * Recreating the probe is also an entry change in the owned directory. When the
 * view sees that directory's modification and change stamps both move, its
 * device is admitted as one whose directory stamps witness their entries
 * (`filesystemListingDevices`), so a plugin source listing can be replayed
 * there instead of enumerated.
 *
 * @evidence contracts/common.md#principled-implementation Clearing old references before a fresh owned probe write prevents previous or rolled-back stamps from certifying content; only observed regular-file metadata establishes a same-device reference.
 * @evidence contracts/common.md#clear-and-simple-design This operation mints and records one probe stamp; input metadata comparison remains in the separability consumer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed writes, inaccessible probes, or a device without a probe cannot be replaced by Date.now or a historical maximum; actual content proof remains necessary.
 * @evidence contracts/common.md#meaningful-documentation Separate native paragraphs explain owned storage, fresh-write evidence, and the second device's private storage.
 * @evidence contracts/portability.md#os-neutral-implementation OS-neutral clock proof uses native owned-path writes and the observing view's bigint device/time metadata, preserving cross-volume and unavailable-probe behavior without a platform clock assumption.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Clear the view's prior entries, then an available directory performs native
 *   path joining, one removal and one write of process-counter text and three
 *   observed metadata reads. Costs include path/counter text and native I/O; a
 *   missing directory skips I/O. Clearing/recording follows the current
 *   reference population, not a scan of project inputs.
 * @evidence contracts/performance.md#reuse-equivalent-work The existing probe path and shared per-view reference table are reused; only a newly minted stamp can authorize signature reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Refresh clears history and retains at most two regular-file device stamps;
 *   failure leaves an empty reference table. The single probe persists in its
 *   generation/process-owned directory until that owner attempts cleanup;
 *   this refresh acquires no separate handle or retry task.
 */
export function refreshFilesystemClockReference(
  /** Owned probe storage, or unavailable storage requiring reference withdrawal. */
  referenceDirectory: string | undefined,
  /** Coherent observing view whose device/time reference will be replaced. */
  filesystem: TtscTransformFilesystemOperations,
  /** Project whose own device must have a reference, when known. */
  projectRoot?: string,
): void {
  filesystemClockReferences(filesystem).clear();
  filesystemListingDevices(filesystem).clear();
  if (referenceDirectory !== undefined)
    mint(referenceDirectory, "clock-reference", filesystem);
  if (projectRoot === undefined) return;
  const device = projectDevice(projectRoot, filesystem);
  if (device === undefined || filesystemClockReferences(filesystem).has(device))
    return;
  const directory = projectClockDirectory(projectRoot);
  if (directory !== undefined)
    // Threads share the process's directory, and one removing the other's probe
    // would withdraw its reference.
    mint(directory, `clock-reference-${threadId}`, filesystem);
}

/**
 * The device a project was first seen on in this view. A delivery already reads
 * its root once to verify the watch on it, and reads no watched directory twice
 * (samchon/ttsc#1735). A project that moved to another device meanwhile finds
 * no reference there and is read by content.
 */
function projectDevice(
  projectRoot: string,
  filesystem: TtscTransformFilesystemOperations,
): bigint | undefined {
  let devices = PROJECT_DEVICES.get(filesystem);
  if (devices === undefined)
    PROJECT_DEVICES.set(filesystem, (devices = new Map()));
  let device = devices.get(projectRoot);
  if (device === undefined)
    try {
      device = filesystem.statBigInt(projectRoot).dev;
      devices.set(projectRoot, device);
    } catch {
      // An unreadable root is asked again next time.
    }
  return device;
}

const PROJECT_DEVICES = new WeakMap<
  TtscTransformFilesystemOperations,
  Map<string, bigint>
>();

/** Record the stamp a fresh probe gets in one directory; a failure adds none. */
function mint(
  referenceDirectory: string,
  name: string,
  filesystem: TtscTransformFilesystemOperations,
): void {
  const references = filesystemClockReferences(filesystem);
  const listings = filesystemListingDevices(filesystem);
  let minted: bigint | undefined;
  try {
    const probe = path.join(referenceDirectory, name);
    // The probe is recreated rather than rewritten, so the owned directory sees
    // an entry change whose effect on its stamps qualifies the device.
    const directory = ():
      | { dev: bigint; mtimeNs: bigint; ctimeNs: bigint }
      | undefined => {
      try {
        return filesystem.lstat(referenceDirectory);
      } catch {
        // A view that cannot state the directory only forgoes the listing.
        return undefined;
      }
    };
    const parent = directory();
    try {
      fs.rmSync(probe, { force: true });
    } catch {
      // A probe that cannot be removed is rewritten in place, which moves no
      // directory stamp, so the device is simply not admitted.
    }
    fs.writeFileSync(probe, `${process.hrtime.bigint()}\n`);
    const stats = filesystem.lstat(probe);
    if (stats.isFile()) {
      minted = stats.dev;
      references.set(stats.dev, stats.mtimeNs);
      const moved = parent === undefined ? undefined : directory();
      if (
        parent !== undefined &&
        moved !== undefined &&
        moved.dev === stats.dev &&
        moved.mtimeNs > parent.mtimeNs &&
        moved.ctimeNs > parent.ctimeNs
      )
        listings.add(stats.dev);
    }
  } catch {
    // A failed refresh leaves no reference, so content comparison continues.
    if (minted === undefined) return;
    references.delete(minted);
    listings.delete(minted);
  }
}
