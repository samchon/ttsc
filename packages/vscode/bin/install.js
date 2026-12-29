#!/usr/bin/env node
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const pkgRoot = path.resolve(__dirname, "..");
const distDir = path.join(pkgRoot, "dist");
const extensionId = "samchon.ttsc";
const version = require(path.join(pkgRoot, "package.json")).version;

function findVsix(existsSync = fs.existsSync) {
  const expected = path.join(distDir, `ttsc-vscode-${version}.vsix`);
  return existsSync(expected) ? expected : null;
}

function createCodeCommand(
  args,
  platform = process.platform,
  env = process.env,
  deps = {},
) {
  if (platform === "win32") {
    const launcher = findWindowsCodeCommand(env, deps);
    const commandShim = createWindowsCommandShim([launcher, ...args]);
    return {
      command: env.ComSpec || "cmd.exe",
      // This script runs without ttsc, so it writes the switches and the quotes
      // of `ttsc/internal/process` by itself. `/v:off` keeps a name between two
      // exclamation marks where Windows expands variables late by default.
      args: ["/d", "/v:off", "/s", "/c", commandShim.payload],
      // The `/c` payload is already fully quoted. Node's Windows spawn escapes
      // each arg again unless told not to, turning `""code.cmd" ...` into
      // `"\"\"code.cmd\" ...\""`, which cmd.exe sees as one un-runnable token
      // after the CVE-2024-27980 argument-escaping change. Pass the payload
      // verbatim so cmd's `/s` strips the outer quotes and runs `code.cmd ...`.
      options: {
        env: { ...env, ...commandShim.environment },
        windowsVerbatimArguments: true,
      },
    };
  }
  return { command: "code", args, options: {} };
}

function findWindowsCodeCommand(env = process.env, deps = {}) {
  const existsSync = deps.existsSync ?? fs.existsSync;
  const spawnSync = deps.spawnSync ?? cp.spawnSync;
  const candidates = [];
  const add = (candidate) => {
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
  };

  for (const candidate of [
    env.LOCALAPPDATA &&
      path.win32.join(
        env.LOCALAPPDATA,
        "Programs",
        "Microsoft VS Code",
        "bin",
        "code.cmd",
      ),
    env.ProgramFiles &&
      path.win32.join(env.ProgramFiles, "Microsoft VS Code", "bin", "code.cmd"),
    env["ProgramFiles(x86)"] &&
      path.win32.join(
        env["ProgramFiles(x86)"],
        "Microsoft VS Code",
        "bin",
        "code.cmd",
      ),
  ]) {
    add(candidate);
  }

  const where = spawnSync("where.exe", ["code.cmd"], {
    encoding: "utf8",
    env,
    windowsHide: true,
  });
  if (!where.error && typeof where.stdout === "string") {
    for (const line of where.stdout.split(/\r?\n/)) add(line.trim());
  }

  return candidates.find((candidate) => existsSync(candidate)) ?? "code.cmd";
}

function createWindowsCommandShim(args) {
  const prefix = "TTSC_VSCODE_COMMAND_SHIM_ARG_";
  const environment = Object.fromEntries(
    args.map((arg, index) => [prefix + index, quoteWindowsArg(arg)]),
  );
  return {
    environment,
    // cmd expands every placeholder exactly once. The environment values are
    // already Windows-command-line arguments, so their literal `%` segments do
    // not expand again and their quotes continue to protect shell metacharacters.
    payload: `"${args.map((_, index) => `%${prefix}${index}%`).join(" ")}"`,
  };
}

function quoteWindowsArg(arg) {
  return `"${String(arg)
    .replace(/(\\*)"/g, "$1$1\\\"")
    .replace(/(\\*)$/, "$1$1")}"`;
}

/** What the script asks of the machine; a test passes its own. */
const machine = {
  env: process.env,
  error: (line) => console.error(line),
  existsSync: fs.existsSync,
  platform: process.platform,
  spawnSync: cp.spawnSync,
};

/**
 * Run the VS Code CLI and return its exit status. A CLI that did not run, or
 * that a signal ended, has no status and counts as failed.
 */
function runCode(args, system, vsixForFallback) {
  const command = createCodeCommand(args, system.platform, system.env, system);
  const result = system.spawnSync(command.command, command.args, {
    stdio: "inherit",
    ...command.options,
  });
  if (result.error && result.error.code === "ENOENT") {
    printCodeNotFound(system.error, vsixForFallback);
    return { missing: true, status: 1 };
  }
  return { missing: false, status: result.status ?? 1 };
}

/** Run the CLI as the last step and explain a failure that cmd.exe hides. */
function finishWithCode(args, system, vsixForFallback) {
  const { missing, status } = runCode(args, system, vsixForFallback);
  if (!missing && system.platform === "win32" && status !== 0) {
    printCodeFailed(system.error, status, vsixForFallback);
  }
  return status;
}

function printCodeNotFound(error, vsixForFallback) {
  error("`code` CLI not found on PATH.");
  error("Either:");
  error(
    "  - Open VS Code, then run \"Shell Command: Install 'code' command in PATH\" from the command palette.",
  );
  if (vsixForFallback) {
    error(
      `  - Or install manually: VS Code > Extensions > \"...\" menu > Install from VSIX > ${vsixForFallback}`,
    );
  }
}

function printCodeFailed(error, status, vsixForFallback) {
  error(`VS Code CLI exited with status ${status}.`);
  if (vsixForFallback) {
    error(
      `Install manually: VS Code > Extensions > "..." menu > Install from VSIX > ${vsixForFallback}`,
    );
  }
}

/** Install or uninstall the bundled extension and return the exit status. */
function main(argv = process.argv.slice(2), system = machine) {
  const sub = argv[0] ?? "install";
  if (sub === "install") {
    const vsix = findVsix(system.existsSync);
    if (!vsix) {
      system.error(
        `No .vsix bundled in ${distDir}. Reinstall @ttsc/vscode or report a packaging bug.`,
      );
      return 1;
    }
    // Remove any previously installed version first so versions do not pile up
    // in VS Code. Ignore its exit status: the extension may not be installed.
    const removed = runCode(
      ["--uninstall-extension", extensionId],
      system,
      vsix,
    );
    if (removed.missing) return 1;
    return finishWithCode(
      ["--install-extension", vsix, "--force"],
      system,
      vsix,
    );
  }
  if (sub === "uninstall") {
    return finishWithCode(["--uninstall-extension", extensionId], system);
  }
  system.error(`Usage: npx @ttsc/vscode <install|uninstall>`);
  return 1;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  createCodeCommand,
  findWindowsCodeCommand,
  findVsix,
  main,
};
