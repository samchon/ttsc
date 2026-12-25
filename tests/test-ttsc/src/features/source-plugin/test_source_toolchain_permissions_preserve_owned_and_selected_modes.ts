import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ensureExecutableGoToolchain } from "../../../../../packages/ttsc/src/plugin/internal/source/ensureExecutableGoToolchain";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies owned and selected toolchains retain their distinct permission
 * policy.
 *
 * 1. Author a nonexecutable tool and normalize its owned mode to 0755. Restore
 *    0666 and require only owner execution for a selected tool.
 * 2. Keep an already executable selected mode unchanged on the warm call.
 * 3. Repair ordinary SDK tools. Leave linked helper files and directories
 *    alone while still repairing the selected launcher. Check byte names on
 *    volumes that accept them.
 * 4. Reject directory inputs without changing their modes or sentinel bytes,
 *    including a gofmt directory beside a recognized SDK's ordinary go file.
 *
 * @evidence contracts/testing.md#behavioral-verification The real repair changes authored tool modes and preserves directories and the targets of secondary links. Each link case also checks the launcher and independent ordinary tools.
 * @evidence contracts/testing.md#independent-expectations Literal original permission masks and authored inert tool files independently establish the owned-versus-selected outcomes. Directory masks 0700/0600 and sentinel bytes must remain unchanged because permission repair admits regular executable files; the SDK fixture explicitly supplies bin/go and src/runtime without executing metadata discovery.
 * @evidence contracts/testing.md#distinguishing-cases Owned normalization, selected nonexecutable repair and selected already executable preservation remain separate cases. POSIX directory twins use 0700 for owned normalization and 0600 for selected nonexecutable input, contrasting with regular files; recognized SDK layout reaches the gofmt kind boundary. Windows has no POSIX mode contract, so its existing early-return population asserts the documented no-op for writable/read-only tools rather than claiming directory-mode coverage.
 * @evidence contracts/testing.md#execution-ownership This source unit invokes actual permission repair with native stat/chmod and no compiler or metadata subprocess. Its POSIX directory counterparts observe file-kind admission only; builder call order and successful native build integration are outside this body's assertions.
 */
export function test_source_toolchain_permissions_preserve_owned_and_selected_modes(): void {
  if (process.platform === "win32") {
    // Windows has no execute bit: the repair is documented to do nothing there.
    // Windows reports 0o666 for a writable file and 0o444 for a read-only one,
    // so a repair that wrongly chmod-ed would visibly rewrite the file.
    const windowsRoot = TestProject.tmpdir(
      "ttsc-toolchain-permissions-source-",
    );
    const windowsTool = path.join(windowsRoot, "go.exe");
    fs.writeFileSync(windowsTool, "authored executable bytes\n");
    for (const mode of [0o666, 0o444]) {
      fs.chmodSync(windowsTool, mode);
      const before = fs.statSync(windowsTool).mode & 0o7777;
      for (const owned of [true, false]) {
        ensureExecutableGoToolchain(windowsTool, owned);
        assert.equal(
          fs.statSync(windowsTool).mode & 0o7777,
          before,
          `windows keeps a ${before.toString(8)} tool unchanged (owned=${owned})`,
        );
      }
    }
    fs.chmodSync(windowsTool, 0o666);
    assert.equal(
      fs.readFileSync(windowsTool, "utf8"),
      "authored executable bytes\n",
    );
    return;
  }
  const root = TestProject.tmpdir("ttsc-toolchain-permissions-source-");
  const tool = path.join(root, "go");
  fs.writeFileSync(tool, "authored executable bytes\n");
  fs.chmodSync(tool, 0o666);
  ensureExecutableGoToolchain(tool, true);
  assert.equal(fs.statSync(tool).mode & 0o7777, 0o755);
  fs.chmodSync(tool, 0o666);
  ensureExecutableGoToolchain(tool, false);
  assert.equal(fs.statSync(tool).mode & 0o7777, 0o766);
  fs.chmodSync(tool, 0o700);
  ensureExecutableGoToolchain(tool, false);
  assert.equal(fs.statSync(tool).mode & 0o7777, 0o700);
  assert.equal(fs.readFileSync(tool, "utf8"), "authored executable bytes\n");

  // Every regular tool of a recognized SDK follows, at any depth.
  for (const owned of [true, false]) {
    const sdk = path.join(root, `sdk-${owned}`);
    const parts = [
      "bin/go",
      "bin/gofmt",
      "pkg/tool/direct",
      "pkg/tool/linux_amd64/compile",
      "pkg/tool/linux_amd64/nested/link",
    ];
    TestProject.writeFiles(sdk, {
      ...Object.fromEntries(parts.map((part) => [part, "inert\n"])),
      "pkg/include/textflag.h": "inert\n",
      "src/runtime/runtime.go": "package runtime\n",
    });
    const other = path.join(sdk, "pkg", "include", "textflag.h");
    for (const file of [...parts.map((part) => path.join(sdk, part)), other])
      fs.chmodSync(file, 0o644);
    ensureExecutableGoToolchain(path.join(sdk, "bin", "go"), owned);
    assert.deepEqual(
      parts.map((part) => fs.statSync(path.join(sdk, part)).mode & 0o7777),
      parts.map(() => (owned ? 0o755 : 0o744)),
      `SDK tools (owned=${owned})`,
    );
    assert.equal(fs.statSync(other).mode & 0o7777, 0o644);
  }

  // Move one part of the SDK outside it and leave a link in its place.
  const links = new TestFailureLedger();
  for (const owned of [true, false]) {
    const tools = ["bin/go", "bin/gofmt", "pkg/tool/host/compile"];
    const locations = ["bin", "pkg", "pkg/tool", "pkg/tool/host", ...tools];
    for (const [index, location] of locations.entries())
      links.row(`${location} (owned=${owned})`, () => {
        const base = path.join(root, `link-${owned}-${index}`);
        const sdk = path.join(base, "sdk");
        TestProject.writeFiles(sdk, {
          ...Object.fromEntries(tools.map((name) => [name, "inert\n"])),
          "src/runtime/runtime.go": "package runtime\n",
        });
        for (const name of tools) fs.chmodSync(path.join(sdk, name), 0o644);
        const entry = path.join(sdk, location);
        const outside = path.join(base, "outside");
        fs.renameSync(entry, outside);
        fs.symlinkSync(outside, entry);
        ensureExecutableGoToolchain(path.join(sdk, "bin/go"), owned);
        const repaired = owned ? 0o755 : 0o744;
        for (const name of tools) {
          const linked = name === location || name.startsWith(location + "/");
          assert.equal(
            fs.statSync(path.join(sdk, name)).mode & 0o7777,
            linked && name !== "bin/go" ? 0o644 : repaired,
            name,
          );
        }
      });
  }
  links.row("a byte name beside a link with its decoded spelling", () => {
    const sdk = path.join(root, "byte-sdk");
    TestProject.writeFiles(sdk, {
      "bin/go": "inert\n",
      "src/runtime/runtime.go": "package runtime\n",
      "pkg/tool/host/ordinary": "inert\n",
      "outside/compile": "inert\n",
    });
    const tools = path.join(sdk, "pkg/tool");
    const raw = Buffer.concat([Buffer.from(tools + "/"), Buffer.from([0xff])]);
    try {
      fs.mkdirSync(raw);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EILSEQ") return;
      throw error;
    }
    const actual = Buffer.concat([raw, Buffer.from("/compile")]);
    const other = path.join(sdk, "outside/compile");
    fs.writeFileSync(actual, "inert\n");
    fs.chmodSync(actual, 0o644);
    fs.chmodSync(other, 0o644);
    fs.symlinkSync(path.dirname(other), path.join(tools, "\ufffd"));
    ensureExecutableGoToolchain(path.join(sdk, "bin/go"), true);
    assert.equal(fs.statSync(other).mode & 0o7777, 0o644);
    assert.equal(fs.statSync(actual).mode & 0o7777, 0o755);
  });
  links.throwIfFailed("secondary SDK links changed permissions");

  const failures: Error[] = [];
  for (const owned of [true, false]) {
    for (const kind of ["go", "gofmt"] as const) {
      const directoryRoot = path.join(root, `${kind}-${owned}`);
      const candidate =
        kind === "go"
          ? path.join(directoryRoot, "go")
          : path.join(directoryRoot, "bin", "gofmt");
      fs.mkdirSync(candidate, { recursive: true });
      const sentinel = path.join(candidate, "sentinel.txt");
      fs.writeFileSync(sentinel, "directory sentinel\n");
      const binary =
        kind === "go" ? candidate : path.join(directoryRoot, "bin", "go");
      if (kind === "gofmt") {
        fs.mkdirSync(path.join(directoryRoot, "src", "runtime"), {
          recursive: true,
        });
        fs.writeFileSync(binary, "inert SDK go bytes\n");
        fs.chmodSync(binary, 0o666);
      }
      const mode = owned ? 0o700 : 0o600;
      fs.chmodSync(candidate, mode);
      try {
        assert.equal(fs.statSync(candidate).isDirectory(), true);
        assert.equal(fs.statSync(candidate).mode & 0o7777, mode);
        ensureExecutableGoToolchain(binary, owned);
        assert.equal(fs.statSync(candidate).isDirectory(), true);
        assert.equal(fs.statSync(candidate).mode & 0o7777, mode);
        if (kind === "gofmt") {
          assert.equal(fs.statSync(binary).isFile(), true);
          assert.equal(
            fs.statSync(binary).mode & 0o7777,
            owned ? 0o755 : 0o766,
          );
          assert.equal(fs.readFileSync(binary, "utf8"), "inert SDK go bytes\n");
        }
      } catch (error) {
        failures.push(
          new Error(`${kind} directory (owned=${owned})`, { cause: error }),
        );
      } finally {
        // Restore traversal permission only after observing the directory mode.
        fs.chmodSync(candidate, 0o700);
      }
      try {
        assert.equal(fs.readFileSync(sentinel, "utf8"), "directory sentinel\n");
      } catch (error) {
        failures.push(
          new Error(`${kind} sentinel (owned=${owned})`, { cause: error }),
        );
      }
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "toolchain directory admission assertions",
    );
}
