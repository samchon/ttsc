import assert from "node:assert/strict";

import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { goToolchainCandidates } from "../../../../../packages/ttsc/src/plugin/internal/source/goToolchainCandidates";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";

/**
 * Verifies the places a Go tool, a toolchain version and the Go settings file
 * are looked for, under Windows and POSIX rules on every system.
 *
 * Each rule used to be reachable only on the system it belongs to, and most of
 * them on none: a build that searches another order than the process launch
 * keys itself on one tool and runs another.
 *
 * 1. List the candidates of a tool name.
 * 2. Choose among them by the kind of file Windows starts first.
 * 3. List the candidates of a toolchain version, which Go itself searches.
 * 4. Tell the settings files whose place follows the working directory.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls GoToolResolution.executableSearchBases, resolveWindowsGoTool and workingPath, goToolchainCandidates and GoEnvironmentReading.hasRelativeFile.
 * @evidence contracts/testing.md#independent-expectations Every expected path is a literal written from libuv's process search, Go's exec.LookPath and Go's os.UserConfigDir.
 * @evidence contracts/testing.md#distinguishing-cases A bare against a qualified and an absolute name, quoted, empty and quoted-empty entries, each variable set, absent and in another spelling, one kind of file beside another, and the same input under both systems.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process and reads no file: the system, its variables and the existing files are passed in.
 */
export function test_go_tools_are_searched_by_the_rules_of_each_system(): void {
  // 1. The candidates of a tool, in search order.
  const cwd = "C:\\work";
  const silent = { NoDefaultCurrentDirectoryInExePath: "" };
  const bases = (
    binary: string,
    env: NodeJS.ProcessEnv,
    ambient: NodeJS.ProcessEnv = {},
  ) =>
    GoToolResolution.executableSearchBases(binary, env, cwd, undefined, {
      env: ambient,
      platform: "win32",
    });
  for (const [binary, env, ambient, expected] of [
    ["go", { PATH: "C:\\a;D:\\b" }, {}, ["C:\\work", "C:\\a", "D:\\b"]],
    ["go", { PATH: "C:\\a" }, silent, ["C:\\a"]],
    [
      "go",
      { PATH: "C:\\a" },
      { nodefaultcurrentdirectoryinexepath: "1" },
      ["C:\\a"],
    ],
    ["go", { PATH: "C:\\a", ...silent }, {}, ["C:\\work", "C:\\a"]],
    ["go", { PATH: ";C:\\a;;" }, silent, ["C:\\a"]],
    ["go", { PATH: '"";C:\\a' }, silent, ["C:\\work", "C:\\a"]],
    ["go", { PATH: "\"C:\\a;b\";'D:\\c;d'" }, silent, ["C:\\a;b", "D:\\c;d"]],
    ["go", { PATH: "bin;\\rooted" }, silent, ["C:\\work\\bin", "C:\\rooted"]],
    ["go", { Path: "C:\\b", path: "C:\\c" }, silent, ["C:\\b"]],
    ["go", { PATH: "C:\\a", Path: "C:\\b" }, silent, ["C:\\a"]],
    ["go", {}, { ...silent, Path: "C:\\parent" }, ["C:\\parent"]],
    ["go", { PATH: "" }, { ...silent, PATH: "C:\\parent" }, []],
  ] as [string, NodeJS.ProcessEnv, NodeJS.ProcessEnv, string[]][])
    assert.deepEqual(
      bases(binary, env, ambient),
      expected.map((directory) => `${directory}\\${binary}`),
      JSON.stringify([env, ambient]),
    );
  const env = { PATH: "C:\\a" };
  for (const [binary, expected] of [
    ["D:\\sdk\\go.exe", "D:\\sdk\\go.exe"],
    ["bin\\go", "C:\\work\\bin\\go"],
    ["bin/go", "C:\\work\\bin\\go"],
    ["..\\go", "C:\\go"],
    ["C:go", "C:\\work\\go"],
  ] as const)
    assert.deepEqual(bases(binary, env), [expected]);

  const posix = (binary: string, variables: NodeJS.ProcessEnv) =>
    GoToolResolution.executableSearchBases(
      binary,
      variables,
      "/work",
      undefined,
      { env: { PATH: "/parent" }, platform: "linux" },
    );
  for (const [variables, expected] of [
    [{ PATH: "/a:/b" }, ["/a/go", "/b/go"]],
    [{ PATH: ":rel:/b;c" }, ["/work/go", "/work/rel/go", "/b;c/go"]],
    [{ PATH: "/link/../b" }, ["/link/../b/go"]],
    [{ PATH: "" }, ["/work/go"]],
    [{ Path: "/a" }, ["/usr/bin/go", "/bin/go"]],
  ] as const)
    assert.deepEqual(posix("go", variables), expected);
  assert.deepEqual(posix("/sdk/go", {}), ["/sdk/go"]);
  assert.deepEqual(posix("./bin/go", {}), ["/work/bin/go"]);
  assert.deepEqual(posix("../go", {}), ["/work/../go"]);
  assert.deepEqual(posix("bin\\go", { PATH: "/a" }), ["/a/bin\\go"]);

  // The parent's switch decides the search, so a kept answer depends on it.
  const witness: PluginBuildEnvironmentWitness.Record = new Map();
  for (const platform of ["linux", "win32"] as const) {
    assert.equal(witness.size, 0);
    GoToolResolution.executableSearchBases("go", env, cwd, witness, {
      env: silent,
      platform,
    });
  }
  assert.deepEqual([...witness.values()], [environmentDigest("")]);

  // 2. A native program precedes every wrapper, wherever each one lies.
  for (const [binary, PATHEXT, files, location, wrapper] of [
    ["go", undefined, ["a\\go.exe", "a\\go.com"], "a\\go.com", false],
    ["go", undefined, ["a\\go.cmd", "b\\go.exe"], "b\\go.exe", false],
    ["go", undefined, ["b\\go.bat", "b\\go.cmd"], "b\\go.bat", true],
    ["go", ".Cmd;.BAT", ["b\\go.bat", "b\\go.cmd"], "b\\go.cmd", true],
    ["go", '".CMD"', ["b\\go.cmd"], "b\\go.cmd", true],
    ["go", ".EXE", ["b\\go.cmd"], null, false],
    ["go", "", ["b\\go.cmd"], "b\\go.cmd", true],
    ["go", undefined, ["a\\go"], null, false],
    ["go.exe", undefined, ["b\\go.exe"], "b\\go.exe", false],
    ["go1.27", undefined, ["a\\go1.27.exe"], "a\\go1.27.exe", false],
    ["go.cmd", ".EXE", ["a\\go.exe", "b\\go.cmd"], "b\\go.cmd", true],
    ["go.BAT", undefined, [], null, true],
  ] as [string, string | undefined, string[], string | null, boolean][])
    assert.deepEqual(
      GoToolResolution.resolveWindowsGoTool(
        binary,
        { PATH: "C:\\a;C:\\b", PATHEXT },
        cwd,
        undefined,
        { env: silent, platform: "win32" },
        (file) => files.some((name) => file === `C:\\${name}`),
      ),
      { location: location === null ? null : `C:\\${location}`, wrapper },
      JSON.stringify([binary, PATHEXT, files]),
    );

  // 3. Go groups entries by double quotes alone and completes an extension.
  const toolchains = (
    variables: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = "win32",
    directory: string = cwd,
  ) => goToolchainCandidates(directory, variables, "go1.27.0", platform);
  assert.deepEqual(
    toolchains({
      ...silent,
      Path: ';"C:\\a;b";C:\\"c d"\\e;;tools',
      PATHEXT: ".EXE;;cmd",
    }),
    ["C:\\a;b", "C:\\c d\\e", "C:\\work\\tools"].flatMap((directory) =>
      ["", ".exe", ".cmd"].map(
        (extension) => `${directory}\\go1.27.0${extension}`,
      ),
    ),
  );
  for (const PATHEXT of [undefined, ""])
    assert.deepEqual(
      toolchains({ PATHEXT }),
      ["", ".com", ".exe", ".bat", ".cmd"].map(
        (extension) => `C:\\work\\go1.27.0${extension}`,
      ),
      "the current directory comes first unless the switch is set",
    );
  assert.deepEqual(toolchains({ PATH: '/a:"b":' }, "darwin", "/work"), [
    "/a/go1.27.0",
    '/work/"b"/go1.27.0',
    "/work/go1.27.0",
  ]);

  // 4. Go reads its settings from GOENV, else from the user's folder.
  for (const [platform, variables, relative] of [
    ["win32", { GOENV: "go.env" }, true],
    ["win32", { GOENV: "\\go.env" }, true],
    ["win32", { GOENV: "D:go.env" }, true],
    ["win32", { GOENV: "D:\\go.env" }, false],
    ["win32", { GOENV: "\\\\server\\share\\go.env" }, false],
    ["win32", { GoEnv: "off", APPDATA: "." }, false],
    ["win32", { GOENV: "", AppData: "." }, true],
    ["win32", { APPDATA: "\\data" }, true],
    ["win32", { APPDATA: "C:\\data", HOME: "." }, false],
    ["win32", {}, false],
    ["darwin", { HOME: "." }, true],
    ["darwin", { HOME: "/home", XDG_CONFIG_HOME: "." }, false],
    ["darwin", { HOME: ".", XDG_CONFIG_HOME: "/config" }, true],
    ["linux", { GOENV: "C:\\go.env" }, true],
    ["linux", { GOENV: "/go.env", HOME: "." }, false],
    ["linux", { GOENV: "off", HOME: "." }, false],
    ["linux", { HOME: "." }, true],
    ["linux", { HOME: ".", XDG_CONFIG_HOME: "" }, true],
    ["linux", { HOME: ".", XDG_CONFIG_HOME: "." }, false],
    ["linux", { HOME: ".", XDG_CONFIG_HOME: "/config" }, false],
    ["linux", { APPDATA: ".", HOME: "/home" }, false],
    ["linux", {}, false],
  ] as [NodeJS.Platform, NodeJS.ProcessEnv, boolean][])
    assert.equal(
      GoEnvironmentReading.hasRelativeFile(variables, platform),
      relative,
      JSON.stringify([platform, variables]),
    );
}
