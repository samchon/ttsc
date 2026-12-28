import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LockRecord } from "../../../internal/LockRecord";
import { createFilesystemPathIdentityContext } from "../../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { ProcessIdentity } from "../../../system/process/ProcessIdentity";
import { PluginBuildLockOwner } from "./PluginBuildLockOwner";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";

/**
 * Process-owned read reservations, one per returned binary cache key, and when
 * each last renewed its record.
 */
type Reservations = Map<string, { token: string; renewedAt: number }>;
const reservations: Reservations = new Map();

/** How old a record in use may grow before {@link PluginBinaryUse.holds}. */
const RENEWAL_MS = 24 * 60 * 60 * 1000;

/**
 * Register reader reservations for returned executable paths until their
 * consumer process ends. Cooperating collectors preserve these records;
 * external deletion or replacement is not prevented by a token. Registration
 * and collection both run under the cache key's build lease. Reservations are
 * readers, not build generations: other readers can share the same executable
 * without holding that exclusive lease during execution.
 *
 * A reader of another process table, such as another container, cannot be
 * probed. Its record protects the executable until a month passed without a use
 * (`ProcessIdentity.expired`); a reader that comes back later builds it again.
 *
 * @evidence contracts/common.md#principled-implementation Per-key publication serializes with deletion while independent reader records preserve concurrent consumers through process lifetime.
 * @evidence contracts/common.md#clear-and-simple-design Registration, local reuse and collector liveness share one reservation representation, separate from builder-generation completion.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual native process absence authorizes collection wherever the reader can be probed; recency, elapsed time and completed builds do not establish there that returned paths are unused.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the exclusive registration premise, distinguishes reader lifetime from producer completion and names the limit for readers that cannot be probed.
 * @evidence contracts/portability.md#os-neutral-implementation Native directory metadata and the shared process identity supply ownership without OS-specific lifetime assumptions.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms Member operations own registration and inspection work.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work holds and retain own process-local reservation reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources retain owns reservation lifetime and release.
 */
export namespace PluginBinaryUse {
  /**
   * Check a binary slot before admission. Only absence permits a build.
   *
   * @evidence contracts/common.md#principled-implementation Publication requires an ordinary executable file at the exact cache name.
   * @evidence contracts/common.md#clear-and-simple-design All adoption paths share this test for missing and invalid entries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link or directory fails before reuse or replacement.
   * @evidence contracts/common.md#meaningful-documentation The caller can distinguish absence from a malformed publication.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat checks the entry itself on each platform.
   * @evidence contracts/performance.md#efficient-algorithms One metadata lookup requires no executable bytes.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each admission needs a current observation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No state survives the lookup.
   */
  export function published(binary: string): boolean {
    const entry = fs.lstatSync(binary, { throwIfNoEntry: false });
    if (entry === undefined) return false;
    if (!entry.isFile())
      throw new Error(`ttsc: invalid plugin binary: ${binary}`);
    return true;
  }

  /**
   * Register this process under the key lease before its binary is returned.
   * One record serves repeated acquisitions of this same key until exit. A
   * record that another module instance of this process published is renewed,
   * since it may be a month old while this binary is handed out now.
   *
   * @param cacheDir Cache entry whose binary is returned.
   * @param held Reservations of this module instance.
   * @param now Current time in milliseconds.
   * @param owner The process the binary is returned to, this one by default.
   * @evidence contracts/common.md#principled-implementation Caller-held key ownership serializes reader publication with GC; records named after the whole process identity share one current-process reader across module instances and keep the readers of two containers with one host name apart.
   * @evidence contracts/common.md#clear-and-simple-design One reservation per physical key avoids per-call reader generations; process facts reuse the shared owner parser and liveness policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publication failures throw rather than returning an unprotected path; no exit callback pretends the process has ended while later callbacks may still consume its binary.
   * @evidence contracts/common.md#meaningful-documentation Native prose states registration timing, held-lease premise and repeated-key reuse.
   * @evidence contracts/portability.md#os-neutral-implementation Node mkdir, lstat and UTF-8 owner records preserve native filesystem behavior; no shell or OS-wide case folding supplies ownership.
   * @evidence contracts/performance.md#efficient-algorithms A first key performs native identity resolution (after the initial holds query), scans U reader entries and owner JSON/path/hostname bytes, and writes one host/PID record. Dead-token removal also traverses their stored directory contents. Repeated keys still resolve identity and check token existence, without scanning unrelated keys; identity resolution includes its delegated native path and case-policy observations.
   * @evidence contracts/performance.md#reuse-equivalent-work A live process reuses one reader token for the same key, while other processes publish their own independent tokens.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One token and map entry remain per distinct physical key until process death; there is no constant key-count bound. Later admission or GC collects the tokens of ended readers, while live or unknown ownership is retained without an age bound; no native handle or exit hook remains installed.
   */
  export function retain(
    cacheDir: string,
    held: Reservations = reservations,
    now: number = Date.now(),
    owner: ProcessIdentity.IOwner = ProcessIdentity.of(),
  ): void {
    if (holds(cacheDir, held, now)) return;
    const identity = createFilesystemPathIdentityContext().resolve(cacheDir);
    const root = path.join(identity.path, ".binary-users");
    fs.mkdirSync(root, { recursive: true });
    // A link is no directory here, whatever it points at.
    if (!fs.lstatSync(root).isDirectory()) {
      throw new Error(`ttsc: invalid plugin binary reader directory: ${root}`);
    }
    hasLiveOwners(identity.path);
    const token = path.join(root, tokenName(owner));
    if (fs.existsSync(token)) {
      if (!ownsToken(token)) {
        throw new Error(
          `ttsc: invalid plugin binary reader ownership: ${token}`,
        );
      }
      renew(token, now);
      held.set(identity.key, { token, renewedAt: now });
      return;
    }
    fs.mkdirSync(token);
    try {
      fs.writeFileSync(
        path.join(token, PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE),
        JSON.stringify(owner),
        { flag: "wx", encoding: "utf8" },
      );
    } catch (error) {
      try {
        fs.rmSync(token, { recursive: true, force: true });
      } catch {}
      throw error;
    }
    held.set(identity.key, { token, renewedAt: now });
  }

  /**
   * Whether this reader's token still contains the owner that named it. Asking
   * is a use, so it renews a record older than a day.
   *
   * @param cacheDir Cache entry whose binary is about to be used.
   * @param held Reservations of this module instance.
   * @param now Current time in milliseconds.
   * @evidence contracts/common.md#principled-implementation The retained path and ordinary owner record must name the same reader. A missing or redirected record requires fresh admission.
   * @evidence contracts/common.md#clear-and-simple-design Registration and reuse apply the same owner check to the selected token.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A recent use timestamp or matching binary filename cannot supply a missing reader reservation.
   * @evidence contracts/common.md#meaningful-documentation The comment states what the token proves and when a use renews it.
   * @evidence contracts/portability.md#os-neutral-implementation Node observes the token path directly without platform-specific process enumeration.
   * @evidence contracts/performance.md#efficient-algorithms Native cache-entry identity resolution includes path text and case-policy observations. A map lookup and one owner record read and hash avoid scanning other readers. Renewal writes at most once a day.
   * @evidence contracts/performance.md#reuse-equivalent-work A repeated key reuses its process-owned token until it is absent or the process ends.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources retain owns the token and map lifetime; this query acquires no handle.
   */
  export function holds(
    cacheDir: string,
    held: Reservations = reservations,
    now: number = Date.now(),
  ): boolean {
    const key = createFilesystemPathIdentityContext().resolve(cacheDir).key;
    const reservation = held.get(key);
    if (reservation === undefined || !ownsToken(reservation.token))
      return false;
    if (now - reservation.renewedAt > RENEWAL_MS) {
      reservation.renewedAt = now;
      renew(reservation.token, now);
    }
    return true;
  }

  /** Reject redirected or replaced reader records before reuse or renewal. */
  function ownsToken(token: string): boolean {
    const record = path.join(
      token,
      PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE,
    );
    const options = { throwIfNoEntry: false } as const;
    if (
      !fs.lstatSync(path.dirname(token), options)?.isDirectory() ||
      !fs.lstatSync(token, options)?.isDirectory() ||
      !fs.lstatSync(record, options)?.isFile()
    )
      return false;
    const owner = PluginBuildLockOwner.read(token);
    return owner !== null && tokenName(owner) === path.basename(token);
  }

  /** The name of a reader's record, which tells its whole identity. */
  function tokenName(owner: ProcessIdentity.IOwner): string {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          owner.hostname.toLowerCase(),
          owner.pid,
          owner.scope,
          owner.start,
        ]),
      )
      .digest("hex");
  }

  /** Date a reader's record to its latest use. */
  function renew(token: string, now: number): void {
    try {
      const time = new Date(now);
      fs.lutimesSync(
        path.join(token, PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE),
        time,
        time,
      );
    } catch {
      // Only readers of other process tables ever judge the record's age.
    }
  }

  /**
   * Preserve any live or unprovable reader while holding the deletion lease.
   * Only readers that ended, did not use the binary for a month in another
   * process table, or were killed before they had written their record
   * authorize its removal.
   *
   * @evidence contracts/common.md#principled-implementation The caller's key lease excludes concurrent registration, and the shared rule proves that a reader ended; malformed or unreadable ownership preserves the payload.
   * @evidence contracts/common.md#clear-and-simple-design One conservative reader scan shares the existing process-owner parser rather than treating producer completion as reader completion.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown ownership and linked/nonordinary reservation directories never authorize deletion; age is not substituted for the liveness of a process that can be probed.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines held-deletion-lease timing and exact absence requirements.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat directory kinds and the shared process identity supply conservative reclamation evidence.
   * @evidence contracts/performance.md#efficient-algorithms A scan visits U reader entries, their paths and JSON/hostname bytes, with at most one native liveness probe per valid record. Recursive deletion adds the contents of each dead token directory. Live owners do not stop scanning, but a native failure ends the scan conservatively, so later dead tokens may remain.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Reader population and liveness must be freshly observed under the collector's lease.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Proven-dead tokens are removed; failed deletion preserves the payload. The scan holds no process or filesystem handle after its synchronous calls.
   */
  export function hasLiveOwners(cacheDir: string): boolean {
    const root = path.join(cacheDir, ".binary-users");
    try {
      const stats = fs.lstatSync(root, { throwIfNoEntry: false });
      if (stats === undefined) return false;
      if (!stats.isDirectory()) return true;
      let protectedOwner = false;
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
          protectedOwner = true;
          continue;
        }
        const token = path.join(root, entry.name);
        const record = fs.lstatSync(
          path.join(
            token,
            PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE,
          ),
          { throwIfNoEntry: false },
        );
        // Registration runs under the lease held here, so a token without a
        // record, or with an empty one, was left by a process that was killed
        // while registering, or by a machine that crashed.
        const unfinished = record === undefined || LockRecord.lost(token);
        const owner = unfinished ? null : PluginBuildLockOwner.read(token);
        if (
          !unfinished &&
          (owner === null || !PluginBuildLockOwner.expired(owner, token))
        )
          protectedOwner = true;
        else fs.rmSync(token, { recursive: true, force: true });
      }
      return protectedOwner;
    } catch {
      return true;
    }
  }
}
