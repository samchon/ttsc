import crypto from "node:crypto";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { GO_TOOL_SCRATCH_VARIABLES } from "./GO_TOOL_SCRATCH_VARIABLES";

/**
 * Hash of the variables that select and configure the Go toolchain a command
 * runs: every `GO` and `CGO_` variable, and the toolchain lookup path, `PATH`
 * and on Windows `PATHEXT`, through which `GOTOOLCHAIN=path` and an `auto`
 * switch find a toolchain.
 *
 * A generated workspace runs the same `go` under the same environment as the
 * module it was generated from, and differs from it only by its own manifests.
 * Its recorded Go environment (`GoWorkspaceEnvironment`) is keyed on the
 * owner's identity, which already carries the module's Go environment as Go
 * reports it, read again whenever any variable changes (`goToolVariables`), and
 * on these variables, which can still make the workspace select another
 * toolchain than the module did. A variable no Go reads, such as `NODE_ENV`,
 * which a bundler sets per mode, therefore replays the workspace instead of
 * copying the module again (samchon/ttsc#1951). The scratch variables every Go
 * tool receives from ttsc are left out, as they are of every reading.
 *
 * @param env Effective environment of the Go invocation.
 * @returns Hex SHA-256 of the name-ordered variables.
 * @evidence contracts/common.md#principled-implementation Exactly the variables Go reads to choose and configure its toolchain are keyed; every other input of the workspace reaches the key through the owner's identity, whose Go reading still keys the whole environment.
 * @evidence contracts/common.md#clear-and-simple-design One projection serves both workspace identities, the binary's and package selection's.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No variable is dropped by name; the projection keeps every variable of the Go and cgo families and the lookup path whatever its value.
 * @evidence contracts/common.md#meaningful-documentation The comment names the selected variables, why the rest is already covered and the case it restores.
 * @evidence contracts/portability.md#os-neutral-implementation Names compare case-insensitively on Windows, where `Path` and `PATH` are one variable, and `PATHEXT` joins the lookup only there.
 * @evidence contracts/performance.md#efficient-algorithms One pass filters the environment and hashes the sorted selection.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A key is computed for each identity from the current environment.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function goToolchainVariables(env: NodeJS.ProcessEnv): string {
  const windows = process.platform === "win32";
  const hash = crypto.createHash("sha256");
  for (const [name, value] of Object.entries(SidecarEnvironment.merge(env))
    .flatMap(([name, value]): [string, string][] => {
      if (value === undefined) return [];
      const key = windows ? name.toUpperCase() : name;
      return SCRATCH.has(key) ||
        !(
          key.startsWith("GO") ||
          key.startsWith("CGO_") ||
          key === "PATH" ||
          (windows && key === "PATHEXT")
        )
        ? []
        : [[key, value]];
    })
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
    hash.update(`\0${name.length}:${name}${value.length}:${value}`);
  return hash.digest("hex");
}

/** The variables every Go tool receives with ttsc's own scratch directory. */
const SCRATCH: ReadonlySet<string> = new Set(GO_TOOL_SCRATCH_VARIABLES);
