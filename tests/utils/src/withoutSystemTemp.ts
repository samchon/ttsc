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
 * through the same scope the SDK reads (`OwnedSynchronousProcess`). Unit
 * tests load ttsc from source, so this is the instance the SDK uses there.
 *
 * @param callback The work to run without a qualified system directory.
 */
export function withoutSystemTemp<T>(callback: () => T): T {
  return OwnedSynchronousProcess.withProjectRoots(
    withoutSystemTemp.directories(),
    callback,
  );
}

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
