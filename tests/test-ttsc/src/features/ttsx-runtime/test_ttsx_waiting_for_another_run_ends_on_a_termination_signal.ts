import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { resolvePhysicalPath } from "../../../../../packages/ttsc/src/internal/pathIdentity/resolvePhysicalPath";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a ttsx run waiting for another run ends at once on SIGINT or
 * SIGTERM.
 *
 * Ttsx holds both signals to clean up before it ends, but a listener runs only
 * when the event loop turns. A run waiting for another run's build, or for the
 * runtime directory lock of its cache, blocked the loop for up to ten minutes
 * and ignored the signal that long.
 *
 * 1. Run ttsx once to learn its build request and where its store locks it.
 * 2. In a fresh cache, hold that request's build admission, start ttsx and wait
 *    until it records itself as a waiter: each signal ends it.
 * 3. In a fresh cache, hold the cache's runtime directory lock, start ttsx and
 *    wait until it tries that lock twice: each signal ends it.
 *
 * @evidence contracts/testing.md#behavioral-verification The built ttsx launcher runs a real project and blocks in its own waits behind locks the test really holds through the production lock owners; readiness is the waiter record and the lock candidates the launcher itself writes, and real signals end it.
 * @evidence contracts/testing.md#independent-expectations Ending by the very signal sent, before a deadline far below the ten-minute wait, follows from the operating system's default action, not from the code under test.
 * @evidence contracts/testing.md#distinguishing-cases The build admission and the runtime directory lock are the two waits a ttsx run meets before its program starts, and SIGINT and SIGTERM are the signals a terminal and a supervisor send. Windows cannot send a catchable signal to another process, and process.kill there ends it outright, so the test runs on POSIX.
 * @evidence contracts/testing.md#execution-ownership The test owns its project and caches below the checkout's ignored `.cache`, kills a launcher that outlives the deadline, releases its locks and removes the root in finally.
 */
export async function test_ttsx_waiting_for_another_run_ends_on_a_termination_signal(): Promise<
  void | false
> {
  if (process.platform === "win32") return false;
  const root = TestProject.physicalPath(
    TestProject.tmpdir(
      "ttsx-waiting-signal-",
      path.join(TestProject.WORKSPACE_ROOT, ".cache"),
    ),
  );
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(path.join(project, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(project, "package.json"),
      JSON.stringify({ name: "waiting", private: true }),
    );
    fs.writeFileSync(
      path.join(project, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "commonjs",
          strict: true,
          outDir: "lib",
          types: [],
        },
        include: ["src"],
      }),
    );
    fs.writeFileSync(
      path.join(project, "src", "main.ts"),
      'console.log("ran");\n',
    );
    const args = (cache: string): string[] => [
      TestProject.TTSX_BIN,
      "--cache-dir",
      cache,
      "src/main.ts",
    ];

    // 1. The request's key, and its lock relative to the cache.
    const learned = path.join(root, "learned");
    fs.mkdirSync(learned);
    const first = childProcess.spawnSync(process.execPath, args(learned), {
      cwd: project,
      env: { ...process.env, TTSC_EXPLAIN_CACHE: "1" },
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.equal(first.stdout.trim(), "ran");
    const key = first.stderr
      .split(/\r?\n/)
      .filter((line) => line.startsWith("ttsx cache: "))
      .map(
        (line) =>
          (JSON.parse(line.slice("ttsx cache: ".length)) as { key: string })
            .key,
      )[0];
    assert.ok(key !== undefined, first.stderr);
    const requestLock = path.relative(
      learned,
      findDirectory(learned, `${key}.lock`) ??
        assert.fail(`no lock of ${key} under ${learned}`),
    );

    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      // 2. Waiting for another run's build of the same request.
      const admitted = path.join(root, `admission-${signal}`);
      fs.mkdirSync(admitted);
      const lockDir = path.join(admitted, requestLock);
      const producer = RuntimeBuildAdmission.enter(lockDir);
      assert.ok(typeof producer === "object", "the test holds the request");
      try {
        const waiters = path.join(lockDir, "current", "waiters");
        await endsOn(signal, args(admitted), project, async (alive) => {
          while (
            !fs.existsSync(waiters) ||
            fs.readdirSync(waiters).length === 0
          )
            await alive();
        });
      } finally {
        producer.release();
      }

      // 3. Waiting for the cache's runtime directory lock.
      const locked = path.join(root, `directory-${signal}`);
      fs.mkdirSync(locked);
      const directoryLock = `${resolvePhysicalPath(locked)}.lock`;
      const lease = acquireDependencyBuildLock(directoryLock);
      assert.ok(lease !== null, "the test holds the runtime directory lock");
      // macOS reports changes made just before the watch began, so the test's
      // own published candidate can arrive here too: it is not an attempt.
      const own = `candidate-${lease.generation}`;
      const attempts: string[] = [];
      const watcher = fs.watch(directoryLock, (_event, name) => {
        if (
          name?.startsWith("candidate-") &&
          name !== own &&
          !attempts.includes(name)
        )
          attempts.push(name);
      });
      try {
        // A second attempt follows a failed one and a sleep of the wait.
        await endsOn(signal, args(locked), project, async (alive) => {
          while (attempts.length < 2) await alive();
        });
      } finally {
        watcher.close();
        releaseDependencyBuildLock(directoryLock, lease);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Start ttsx, wait until `blocked` sees it waiting, send `signal`, and require
 * the launcher to end by that signal while the test still holds the lock.
 */
async function endsOn(
  signal: NodeJS.Signals,
  args: string[],
  cwd: string,
  blocked: (alive: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const child = childProcess.spawn(process.execPath, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const closed = new Promise<NodeJS.Signals | null>((resolve) =>
    child.once("close", (_code, ended) => resolve(ended)),
  );
  try {
    const deadline = Date.now() + 120_000;
    await blocked(async () => {
      assert.ok(
        child.exitCode === null && child.signalCode === null,
        `ttsx ended before it waited: ${output}`,
      );
      assert.ok(Date.now() <= deadline, `ttsx never waited: ${output}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    child.kill(signal);
    // The test keeps the lock, so a run that ignores the signal never ends:
    // the limit only guards against that hang.
    const ended = await Promise.race([
      closed,
      new Promise<"blocked">((resolve) =>
        setTimeout(() => resolve("blocked"), 60_000).unref(),
      ),
    ]);
    assert.equal(ended, signal, `${signal} while ttsx waits: ${output}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await closed;
  }
}

/** The first directory named `name` below `root`, breadth first. */
function findDirectory(root: string, name: string): string | undefined {
  const queue = [root];
  for (let directory; (directory = queue.shift()) !== undefined; )
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const child = path.join(directory, entry.name);
      if (entry.name === name) return child;
      queue.push(child);
    }
  return undefined;
}
