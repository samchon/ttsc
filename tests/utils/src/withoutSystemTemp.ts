import os from "node:os";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../../packages/ttsc/src/internal/OwnedSynchronousProcess";

/**
 * Run a synchronous callback while every system temporary directory the SDK
 * selects from is an operation project root, so private state falls back to the
 * installation's `node_modules/.cache/ttsc/temp`.
 *
 * The SDK's documented candidates are the ambient temporary directory and the
 * platform's own: `/tmp`, or the account profile's `AppData\Local\Temp` on
 * Windows, which the OS account database names. A test cannot move those, but
 * an operation whose project contains them is the real case this reproduces,
 * through the same scope the SDK reads (`OwnedSynchronousProcess`). Unit tests
 * load ttsc from source, so this is the instance the SDK uses there.
 *
 * @param callback The work to run without a qualified system directory.
 * @evidence contracts/common.md#principled-implementation The SDK's own project-root scope refuses the system candidates by its containment rule; no selector member or environment variable is replaced.
 * @evidence contracts/common.md#clear-and-simple-design One wrapper around the real scope; the namespace names the directories it covers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No stub stands in for the selector, so the installation candidate is reached exactly as a project containing the system directories reaches it.
 * @evidence contracts/common.md#meaningful-documentation The comment names the candidates, why a test cannot move them and which SDK instance unit tests load.
 * @evidence contracts/portability.md#os-neutral-implementation The directories come from Node's temporary directory and the platform's own, read from the OS account database on Windows.
 * @evidence contracts/performance.md#efficient-algorithms Two path computations and one scope entry around the callback.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call reads the current ambient temporary directory.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The scope ends when the callback returns or throws; nothing is retained.
 */
export function withoutSystemTemp<T>(callback: () => T): T {
  return OwnedSynchronousProcess.withProjectRoots(
    withoutSystemTemp.directories(),
    callback,
  );
}

/**
 * The directories {@link withoutSystemTemp} makes operation project roots.
 *
 * @evidence contracts/common.md#principled-implementation The list is the SDK's documented system candidates: the ambient temporary directory and the platform's own.
 * @evidence contracts/common.md#clear-and-simple-design One member computes the list for the wrapper and for any test that asserts it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither directory is created, moved or rewritten.
 * @evidence contracts/common.md#meaningful-documentation The member comment names the host the list describes.
 * @evidence contracts/portability.md#os-neutral-implementation `/tmp` on POSIX and the account profile's `AppData\Local\Temp` on Windows, the account home read from the OS account database.
 * @evidence contracts/performance.md#efficient-algorithms Two path computations per call.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The ambient temporary directory can change between calls.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A returned array is the caller's; nothing is retained.
 */
export namespace withoutSystemTemp {
  /** The system temporary directories the SDK selects from on this host. */
  export function directories(): string[] {
    return [
      os.tmpdir(),
      process.platform === "win32"
        ? path.join(os.userInfo().homedir, "AppData", "Local", "Temp")
        : "/tmp",
    ];
  }
}
