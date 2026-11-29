import assert from "node:assert/strict";
import childProcess from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies that a manifest-less runtime keeps private dependency storage when
 * every system temporary directory lies inside an operation project root.
 *
 * Without a run manifest, a process claimed its dependency cache only below a
 * qualified system temporary directory, so loading a TypeScript dependency
 * threw. The selector now ends with the project installation's
 * `node_modules/.cache/ttsc/temp`, which the claim, the dead-owner sweep and
 * the exit removal all accept.
 *
 * 1. Seed a dead and a live owner directory below the installation's
 *    `temp/ttsx-dep`.
 * 2. In a fresh process, make the ambient and platform temporary directories
 *    operation project roots and acquire the dependency cache.
 * 3. Observe the cache below the installation's `temp/ttsx-dep`, its removal at
 *    exit, the dead owner's removal and the live owner's retention.
 *
 * @evidence contracts/testing.md#behavioral-verification A fresh Node process loads the actual dependencyCacheRoot and OwnedSynchronousProcess sources through the unit loader, deletes TTSX_RUNTIME_MANIFEST and acquires the cache inside withProjectRoots; the test asserts the returned directory, its removal after exit and the seeded owners' fates.
 * @evidence contracts/testing.md#independent-expectations The documented `node_modules/.cache/ttsc/temp/ttsx-dep/process-<pid>-` layout, the documented system candidates (the ambient temporary directory, `/tmp` on POSIX and the account profile's `AppData\Local\Temp` on Windows), an ESRCH-observed departed PID and this live process define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases A departed owner is removed while a live owner stays, and the acquiring process's own directory exists until its exit. System placement and the legacy sweep there are owned by test_dependency_cache_sweeps_a_dead_prior_owner_record.
 * @evidence contracts/testing.md#execution-ownership This unit owns at most eight inert seed completions for ESRCH preparation and one fresh acquisition process using production source; it installs, builds and bootstraps nothing, and removes its fixture tree in finally.
 */
export function test_dependency_cache_falls_back_to_the_installation_temp(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-installation-cache-")),
  );
  try {
    const project = path.join(root, "project");
    const parent = path.join(
      project,
      "node_modules",
      ".cache",
      "ttsc",
      "temp",
      "ttsx-dep",
    );
    const departed = endedProcessId();
    const nonce = crypto.randomBytes(8).toString("hex");
    const dead = path.join(parent, `process-${departed}-${nonce}`);
    const live = path.join(parent, `process-${process.pid}-${nonce}`);
    for (const [directory, pid] of [
      [dead, departed],
      [live, process.pid],
    ] as const) {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(
        path.join(directory, "owner.json"),
        JSON.stringify({ hostname: os.hostname(), pid }),
        "utf8",
      );
    }
    fs.writeFileSync(path.join(project, "package.json"), "{}\n");
    const source = (relative: string): string =>
      fileURLToPath(
        new URL(
          `../../../../../packages/ttsc/src/${relative}`,
          import.meta.url,
        ),
      );
    const loader = new URL(
      "../../../../../config/register-unit-loader.mjs",
      import.meta.url,
    ).href;
    const script = [
      "delete process.env.TTSX_RUNTIME_MANIFEST;",
      'const os = require("node:os");',
      'const path = require("node:path");',
      `const { OwnedSynchronousProcess } = require(${JSON.stringify(source("internal/OwnedSynchronousProcess.ts"))});`,
      `const { dependencyCacheRoot } = require(${JSON.stringify(source("launcher/internal/runtime/dependencyCacheRoot.ts"))});`,
      'const platform = process.platform === "win32"',
      '  ? path.join(os.userInfo().homedir, "AppData", "Local", "Temp")',
      '  : "/tmp";',
      `const directory = OwnedSynchronousProcess.withProjectRoots([os.tmpdir(), platform], () => dependencyCacheRoot({}, ${JSON.stringify(project)}));`,
      "process.stdout.write(JSON.stringify(directory));",
    ].join("\n");
    const run = childProcess.spawnSync(
      process.execPath,
      ["--import", loader, "-e", script],
      {
        cwd: project,
        encoding: "utf8",
        maxBuffer: 1024 * 1024 * 64,
        timeout: 120_000,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
    );
    assert.equal(run.error, undefined);
    assert.equal(run.signal, null, run.stderr);
    assert.equal(run.status, 0, run.stderr);
    const directory = JSON.parse(run.stdout) as string;
    assert.equal(path.dirname(directory), parent);
    assert.ok(
      path.basename(directory).startsWith(`process-${run.pid}-`),
      directory,
    );
    assert.equal(fs.existsSync(directory), false, "exit removal");
    assert.equal(fs.existsSync(dead), false, "the departed owner remained");
    assert.equal(fs.existsSync(live), true, "the live owner was removed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** A PID observed absent after its process completed. */
function endedProcessId(): number {
  for (let attempt = 0; attempt < 8; attempt++) {
    const child = childProcess.spawnSync(process.execPath, ["-e", ""], {
      windowsHide: true,
      timeout: 30_000,
      killSignal: "SIGKILL",
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, child.stderr?.toString());
    try {
      process.kill(child.pid, 0);
    } catch (cause) {
      assert.ok(cause instanceof Error && "code" in cause);
      assert.equal(cause.code, "ESRCH");
      return child.pid;
    }
  }
  throw new Error("no completed child PID was observed absent");
}
