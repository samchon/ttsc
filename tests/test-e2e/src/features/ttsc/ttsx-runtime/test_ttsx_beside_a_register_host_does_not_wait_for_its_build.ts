import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { ProjectFixtures } from "../../../internal/ttsc/internal/ProjectFixtures";
import {
  TTSX_REGISTER,
  linkTtscPackage,
} from "../../../internal/ttsc/internal/ttsx-register";

/**
 * Verifies a ttsx run beside a live `ttsc/register` host of the same project
 * builds on its own instead of waiting for the host's build.
 *
 * One run produces a runtime build at a time, and a run that misses meanwhile
 * waits for it to be stored. The register host never stored its build before it
 * exited, so a `node -r ttsc/register server.ts` kept every ttsx run of the
 * project waiting for up to ten minutes.
 *
 * 1. Start a register host whose program stays alive, and wait for its first line,
 *    after its build.
 * 2. Run ttsx on another entry of the project: it completes without waiting.
 * 3. Stop the host, and run ttsx again: the build is reused.
 *
 * @evidence contracts/testing.md#behavioral-verification A real register host stays alive beside a real ttsx run; the run's printed value, its cache decisions and its completion before a two-minute bound are observed.
 * @evidence contracts/testing.md#independent-expectations The scenario starts the host's build first, so the only build the ttsx run could wait for is the host's.
 * @evidence contracts/testing.md#distinguishing-cases The old host holds the build's admission until it exits, so the ttsx run reports waiting and passes the bound; a host that parks its build releases it at once.
 * @evidence contracts/testing.md#execution-ownership This named E2E entry owns one register host and two launcher runs over one TestProject fixture, and stops the host before it returns.
 * @evidence contracts/e2e.md#necessary-boundary The wait crosses processes: the host's admission, the launcher's lookup and the store they share.
 * @evidence contracts/e2e.md#shared-execution One project serves both programs, as it does for a user running a server and a script.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The host is started and observed ready before the run, and stopped and awaited before the last run.
 * @evidence contracts/e2e.md#preserved-coverage Execution output is asserted for the host and each run alongside the decisions.
 */
export async function test_ttsx_beside_a_register_host_does_not_wait_for_its_build(): Promise<void> {
  const root = ProjectFixtures.create({
    "package.json": JSON.stringify({ name: "register-beside", private: true }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "commonjs",
        strict: true,
        outDir: "lib",
        types: [],
      },
      include: ["src"],
    }),
    "src/server.ts": [
      `console.log("server up");`,
      `const host = (globalThis as any).process;`,
      `host.stdin.on("data", () => host.exit(0));`,
      ``,
    ].join("\n"),
    "src/script.ts": `console.log("script ran");\n`,
  });
  linkTtscPackage(root);
  // The project's own installed compiler, which the runtime build store
  // accepts; the harness's seeded binary has no package authority.
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    path.join(root, "node_modules", "typescript"),
    "junction",
  );
  const env = {
    ...process.env,
    TTSC_EXPLAIN_CACHE: "1",
    TTSC_BINARY: undefined,
    TTSC_TSGO_BINARY: undefined,
  };
  const run = (): string[] => {
    const result = TestProject.spawn(TestProject.TTSX_BIN, ["src/script.ts"], {
      cwd: root,
      env,
      timeout: 120_000,
    });
    assert.equal(result.error, undefined, "the run completes");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "script ran");
    return String(result.stderr)
      .split(/\r?\n/)
      .filter((line) => line.startsWith("ttsx cache: "))
      .map(
        (line) =>
          (
            JSON.parse(line.slice("ttsx cache: ".length)) as {
              outcome: string;
            }
          ).outcome,
      );
  };

  const host = spawn(
    process.execPath,
    ["--require", TTSX_REGISTER, "src/server.ts"],
    {
      cwd: root,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const exited = new Promise<number | null>((resolve) =>
    host.once("exit", (code) => resolve(code)),
  );
  try {
    let stderr = "";
    host.stderr.setEncoding("utf8").on("data", (text: string) => {
      stderr += text;
    });
    await new Promise<void>((resolve, reject) => {
      let stdout = "";
      host.stdout.setEncoding("utf8").on("data", (text: string) => {
        stdout += text;
        if (stdout.includes("server up")) resolve();
      });
      void exited.then((code) =>
        reject(new Error(`register host exited with ${code}: ${stderr}`)),
      );
    });

    const beside = run();
    assert.ok(
      !beside.includes("waited"),
      `the run did not wait for the host: ${JSON.stringify(beside)}`,
    );
  } finally {
    host.stdin.end("stop\n");
    if ((await Promise.race([exited, delay(30_000)])) === "timeout") {
      host.kill();
      await exited;
    }
  }
  assert.ok(run().includes("reused"), "a later run reuses the build");
}

function delay(milliseconds: number): Promise<"timeout"> {
  return new Promise((resolve) =>
    setTimeout(() => resolve("timeout"), milliseconds),
  );
}
