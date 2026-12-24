import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * A `PATH` value that puts the local Go SDK (`~/go-sdk/go/bin`) first when it
 * exists, for hosts that install Go outside the system `PATH`.
 */
export function lintGoPath(): string | undefined {
  const localGo = path.join(os.homedir(), "go-sdk", "go", "bin");
  return fs.existsSync(localGo)
    ? `${localGo}${path.delimiter}${process.env.PATH ?? ""}`
    : process.env.PATH;
}
