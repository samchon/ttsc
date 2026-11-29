import assert from "node:assert/strict";

import { goToolchainVariables } from "../../../../../packages/ttsc/src/plugin/internal/source/goToolchainVariables";

/**
 * Verifies the generated workspace's key takes exactly the variables that
 * select and configure Go's toolchain (samchon/ttsc#1951).
 *
 * The binary's and package selection's workspace answers were keyed on the
 * whole environment, so a bundler's `NODE_ENV` copied the plugin module again
 * on every mode switch. Their owners' identities already carry the module's Go
 * reading, so the workspace adds only what can still make it select another
 * toolchain: the Go and cgo variables and the toolchain lookup path.
 *
 * 1. Change variables no Go reads, which a bundler and a terminal set, and the
 *    scratch variables every Go tool receives from ttsc: the key holds.
 * 2. Change a Go variable, a cgo variable and the lookup path: each moves the key.
 * 3. On Windows, spell `PATH` as `Path` and change `PATHEXT`: the spelling holds
 *    and the extension list moves the key.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls goToolchainVariables on literal environments and compares the resulting keys.
 * @evidence contracts/testing.md#independent-expectations Which variables matter follows from what the Go command reads to choose its toolchain, listed in `go help environment` and its toolchain lookup.
 * @evidence contracts/testing.md#distinguishing-cases Bundler and terminal variables, ttsc's scratch variables, Go and cgo variables, the lookup path, and Windows name case and executable extensions.
 * @evidence contracts/testing.md#execution-ownership A pure source unit with no filesystem or process effect.
 */
export function test_go_toolchain_variables_key_only_what_selects_the_toolchain(): void {
  const base: NodeJS.ProcessEnv = {
    GOFLAGS: "-mod=readonly",
    CGO_ENABLED: "0",
    PATH: "/usr/local/go/bin",
    HOME: "/home/user",
  };
  const key = goToolchainVariables(base);

  // 1. Variables no Go reads, and ttsc's own scratch.
  for (const unrelated of [
    { NODE_ENV: "production" },
    { NODE_ENV: "development", FORCE_COLOR: "1", NO_COLOR: "1" },
    { npm_lifecycle_event: "build", CI: "true" },
    { TEMP: "/tmp/a", TMP: "/tmp/a", TMPDIR: "/tmp/a", GOTMPDIR: "/tmp/a" },
  ])
    assert.equal(
      goToolchainVariables({ ...base, ...unrelated }),
      key,
      JSON.stringify(unrelated),
    );

  // 2. What selects and configures the toolchain.
  for (const relevant of [
    { GOFLAGS: "-tags=other" },
    { GOTOOLCHAIN: "path" },
    { CGO_ENABLED: "1" },
    { PATH: "/opt/go/bin:/usr/local/go/bin" },
  ])
    assert.notEqual(
      goToolchainVariables({ ...base, ...relevant }),
      key,
      JSON.stringify(relevant),
    );

  // 3. Windows names are case-insensitive, and PATHEXT joins the lookup.
  if (process.platform === "win32") {
    const { PATH, ...rest } = base;
    assert.equal(goToolchainVariables({ ...rest, Path: PATH }), key);
    assert.notEqual(
      goToolchainVariables({ ...base, PATHEXT: ".EXE;.BAT" }),
      goToolchainVariables({ ...base, PATHEXT: ".EXE" }),
    );
  }
}
