import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

import { WindowsCommandLine } from "../../../../../packages/ttsc/src/system/process/WindowsCommandLine";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the VS Code install script finds the editor's command, starts it
 * through a shim on Windows, and answers with the status it ended with.
 *
 * Windows commonly exposes VS Code's CLI as `code.cmd`, which direct
 * `spawnSync("code")` does not reliably resolve. The npm `ttsc-vscode` shim
 * must route through `cmd.exe` on Windows while keeping direct `code` execution
 * on POSIX.
 *
 * 1. Build the command: POSIX starts `code` with the arguments themselves, and
 *    Windows starts `cmd.exe`, which reads each argument quoted from its own
 *    environment slot, a quote and the backslashes around it included. The
 *    quotes and the switches are those of ttsc, and `/v:off` keeps a name
 *    between two exclamation marks (samchon/ttsc#4030).
 * 2. Look for `code.cmd`: each installed place is chosen when those before it are
 *    absent, and what `where.exe` reports comes last. Without any of them, or
 *    when `where.exe` fails, the bare `code.cmd` is left.
 * 3. Run the script to install: it answers with the last command's status, and
 *    fails with a reason when the command or the bundled package is missing.
 * 4. Run it to uninstall, on both platforms, and with an unknown word: a missing
 *    command, a failed one and the usage are told apart.
 *
 * @evidence contracts/testing.md#behavioral-verification Requires the real packages/vscode/bin/install.js and calls createCodeCommand for linux and for win32 (with injected existsSync/spawnSync), and findWindowsCodeCommand, asserting the full returned command objects including the TTSC_VSCODE_COMMAND_SHIM_ARG_n environment slots and windowsVerbatimArguments. It then calls main with a supplied system and compares its status, the commands it ran and what it printed.
 * @evidence contracts/testing.md#independent-expectations The expected objects are literal: the argument `C:\tmp & 100%\ttsc.vsix` contains a space, an ampersand and a percent sign and must appear quoted inside its own environment slot, while the cmd payload only holds %slot% placeholders. cmd.exe itself never interprets these strings in this test, so the quoting is checked as data, not as shell behavior.
 * @evidence contracts/testing.md#distinguishing-cases The linux platform returns a direct `code` command with unmodified args; win32 returns the cmd shim. For lookup, an absent installation yields the default `code.cmd` and a present LOCALAPPDATA installation is chosen while the differing path `where.exe` reports does not exist. Every candidate place is chosen when the earlier ones are absent, and a failed where.exe adds none. The script itself distinguishes a missing CLI, a failed and a signalled one, a missing package and an unknown word.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/ttscserver; it loads install.js, whose main does not start on loading, and calls its exported functions with injected filesystem and process doubles, so no VS Code, cmd.exe or child process runs.
 */
export const test_vscode_install_script_uses_windows_command_shim = () => {
  const repo = TestProject.WORKSPACE_ROOT;
  const requireFromRepo = createRequire(path.join(repo, "package.json"));
  const mod = requireFromRepo(
    path.join(repo, "packages", "vscode", "bin", "install.js"),
  ) as {
    createCodeCommand: (
      args: string[],
      platform?: NodeJS.Platform,
      env?: NodeJS.ProcessEnv,
      deps?: {
        existsSync?: (path: string) => boolean;
        spawnSync?: () => { error?: Error; stdout?: string };
      },
    ) => {
      args: string[];
      command: string;
      options: {
        env?: NodeJS.ProcessEnv;
        windowsVerbatimArguments?: boolean;
      };
    };
    main: (argv: string[], system: object) => number;
    findWindowsCodeCommand: (
      env?: NodeJS.ProcessEnv,
      deps?: {
        existsSync?: (path: string) => boolean;
        spawnSync?: () => { error?: Error; stdout?: string };
      },
    ) => string;
  };

  const args = ["--install-extension", "C:\\tmp & 100%\\ttsc.vsix", "--force"];
  assert.deepEqual(mod.createCodeCommand(args, "linux"), {
    command: "code",
    args,
    options: {},
  });

  const noCodeCmd = {
    existsSync: () => false,
    spawnSync: () => ({ stdout: "" }),
  };
  const cmdSwitches = ["/d", "/v:off", "/s", "/c"];
  const payload =
    '"%TTSC_VSCODE_COMMAND_SHIM_ARG_0% %TTSC_VSCODE_COMMAND_SHIM_ARG_1% %TTSC_VSCODE_COMMAND_SHIM_ARG_2% %TTSC_VSCODE_COMMAND_SHIM_ARG_3%"';
  assert.deepEqual(
    mod.createCodeCommand(args, "win32", { ComSpec: "cmd" }, noCodeCmd),
    {
      command: "cmd",
      args: [...cmdSwitches, payload],
      options: {
        env: {
          ComSpec: "cmd",
          TTSC_VSCODE_COMMAND_SHIM_ARG_0: '"code.cmd"',
          TTSC_VSCODE_COMMAND_SHIM_ARG_1: '"--install-extension"',
          TTSC_VSCODE_COMMAND_SHIM_ARG_2: '"C:\\tmp & 100%\\ttsc.vsix"',
          TTSC_VSCODE_COMMAND_SHIM_ARG_3: '"--force"',
        },
        windowsVerbatimArguments: true,
      },
    },
  );

  assert.deepEqual([...WindowsCommandLine.SWITCHES], cmdSwitches);

  const codeCmd =
    "C:\\Users\\sam\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd";
  const env = {
    ComSpec: "cmd",
    LOCALAPPDATA: "C:\\Users\\sam\\AppData\\Local",
  };
  const deps = {
    existsSync: (candidate: string) => candidate === codeCmd,
    spawnSync: () => ({ stdout: "D:\\repo\\node_modules\\.bin\\code.cmd\r\n" }),
  };
  assert.equal(mod.findWindowsCodeCommand(env, deps), codeCmd);
  assert.deepEqual(mod.createCodeCommand(args, "win32", env, deps), {
    command: "cmd",
    args: [...cmdSwitches, payload],
    options: {
      env: {
        ...env,
        TTSC_VSCODE_COMMAND_SHIM_ARG_0: `"${codeCmd}"`,
        TTSC_VSCODE_COMMAND_SHIM_ARG_1: '"--install-extension"',
        TTSC_VSCODE_COMMAND_SHIM_ARG_2: '"C:\\tmp & 100%\\ttsc.vsix"',
        TTSC_VSCODE_COMMAND_SHIM_ARG_3: '"--force"',
      },
      windowsVerbatimArguments: true,
    },
  });

  // Every place is tried in order, and `where.exe` answers after them.
  const places = [
    codeCmd,
    "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd",
    "C:\\Program Files (x86)\\Microsoft VS Code\\bin\\code.cmd",
    "D:\\first\\code.cmd",
    "D:\\second\\code.cmd",
  ];
  const everywhere = {
    ...env,
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
  };
  const lookup = (present: string[], error?: Error): string =>
    mod.findWindowsCodeCommand(everywhere, {
      existsSync: (candidate) => present.includes(candidate),
      spawnSync: () => ({ stdout: ` ${places[3]}\r\n${places[4]}\n`, error }),
    });
  places.forEach((place, index) =>
    assert.equal(lookup(places.slice(index)), place),
  );
  assert.equal(lookup(places.slice(3), new Error("ENOENT")), "code.cmd");

  // Backslashes before a quote and at the end would end the quoting early. The
  // script cannot import the rule of ttsc, so both answer the same cases.
  for (const [argument, expected] of [
    ["", '""'],
    ["a b", '"a b"'],
    ["C:\\a\\b", '"C:\\a\\b"'],
    ["C:\\!name!\\", '"C:\\!name!\\\\"'],
    ['a\\"b\\', '"a\\\\\\"b\\\\"'],
  ] as const)
    assert.deepEqual(
      [
        mod.createCodeCommand([argument], "win32", env, deps).options.env!
          .TTSC_VSCODE_COMMAND_SHIM_ARG_1,
        WindowsCommandLine.quote(argument),
      ],
      [expected, expected],
    );

  // The script answers with the status of the last command.
  const run = (props: {
    argv: string[];
    platform?: string;
    answers?: object[];
    bundled?: boolean;
  }): { status: number; ran: string[]; said: string } => {
    const ran: string[] = [];
    const said: string[] = [];
    const answers = [...(props.answers ?? [])];
    const status = mod.main(props.argv, {
      env: {},
      error: (line: string) => said.push(line),
      existsSync: (candidate: string) =>
        candidate.endsWith(".vsix") && props.bundled !== false,
      platform: props.platform ?? "linux",
      spawnSync: (command: string, argv: string[], options: any) => {
        if (command === "where.exe") return { stdout: "" };
        assert.equal(options.stdio, "inherit");
        ran.push([command, ...argv].join(" "));
        if (command === "cmd.exe")
          said.push(options.env.TTSC_VSCODE_COMMAND_SHIM_ARG_2);
        return answers.shift();
      },
    });
    assert.equal(answers.length, 0, "every authored answer is used");
    return { status, ran, said: said.join("\n") };
  };
  const missing = { error: Object.assign(new Error(), { code: "ENOENT" }) };
  const { version } = requireFromRepo("./packages/vscode/package.json");
  const vsix = path.join(
    repo,
    "packages",
    "vscode",
    "dist",
    `ttsc-vscode-${version}.vsix`,
  );
  const both = [
    "code --uninstall-extension samchon.ttsc",
    `code --install-extension ${vsix} --force`,
  ];
  for (const [props, status, ran, said] of [
    [{ argv: [], answers: [{ status: 9 }, { status: 0 }] }, 0, both, /^$/],
    [
      { argv: ["install"], answers: [{ status: 0 }, { status: 3 }] },
      3,
      both,
      /^$/,
    ],
    [
      { argv: ["install"], answers: [{ status: 0 }, { status: null }] },
      1,
      both,
      /^$/,
    ],
    [
      { argv: ["install"], answers: [missing] },
      1,
      both.slice(0, 1),
      /not found on PATH[^]*Install from VSIX > .*\.vsix/,
    ],
    [{ argv: ["install"], bundled: false }, 1, [], /No \.vsix bundled/],
    [
      { argv: ["uninstall"], answers: [{ status: 0 }] },
      0,
      both.slice(0, 1),
      /^$/,
    ],
    [
      { argv: ["uninstall"], answers: [missing] },
      1,
      both.slice(0, 1),
      /not found on PATH(?![^]*Install from VSIX)/,
    ],
    [
      { argv: ["uninstall"], platform: "win32", answers: [{ status: 4 }] },
      4,
      [`cmd.exe /d /v:off /s /c ${payload.replace(/ %[^ ]*3%/, "")}`],
      /^"samchon\.ttsc"\nVS Code CLI exited with status 4\.$/,
    ],
    [
      { argv: ["uninstall"], platform: "win32", answers: [missing] },
      1,
      [`cmd.exe /d /v:off /s /c ${payload.replace(/ %[^ ]*3%/, "")}`],
      /not found on PATH(?![^]*exited with status)/,
    ],
    [{ argv: ["remove"] }, 1, [], /^Usage: /],
  ] as [Parameters<typeof run>[0], number, string[], RegExp][]) {
    const answer = run(props);
    assert.deepEqual([answer.status, answer.ran], [status, ran]);
    assert.match(answer.said, said);
  }
};
