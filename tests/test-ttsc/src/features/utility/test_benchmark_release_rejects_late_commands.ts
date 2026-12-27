import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";

import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { loadBenchmarkInstallation } from "../../internal/loadBenchmarkInstallation";

/**
 * Verifies an expired benchmark cannot report a successful measurement (#3344).
 *
 * 1. Let a launcher exit while another owner holds its pipes, then close late.
 * 2. Refuse termination, leave the idle reading pending or fail a pipe.
 * 3. Check the rejection, sampler release and ownership of each open handle.
 *
 * @evidence contracts/testing.md#behavioral-verification The release runner observes a launch, streams, close and the deadline. Its caller sees the final rejection.
 * @evidence contracts/testing.md#independent-expectations A zero exit code cannot extend the twenty-minute deadline. Only a live launcher needs termination. Each command acquired exactly one sampler.
 * @evidence contracts/testing.md#distinguishing-cases Separate exit from close, a refused kill from a completed one, and an incomplete reading from an open process. The failed-command case covers normal close.
 * @evidence contracts/testing.md#execution-ownership A unit owns the event source and sampler. The timer guard ends the actual command deadline without a real wait.
 */
export async function test_benchmark_release_rejects_late_commands(): Promise<void> {
  const load = loadBenchmarkInstallation();
  for (const mode of ["late", "refused", "idle", "stdout", "stderr"] as const) {
    const idle = Promise.withResolvers<number>();
    let stops = 0;
    let released = 0;
    const kills: string[] = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 101,
      exitCode: mode === "late" || mode === "idle" ? 0 : null,
      signalCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: (signal: string) => {
        kills.push(signal);
        if (mode === "stdout") throw new Error("signal refused");
        return false;
      },
      unref: () => ++released,
    });
    const installation = load({
      spawn: () => child,
      ready: async () => ({
        follow: () => {},
        now: () => idle.promise,
        stop: async () => ++stops,
      }),
    });
    const pending = installation.run("candidate", "plain", ["host"], true);
    const pipe = mode === "stdout" || mode === "stderr";
    const check = assert.rejects(
      pending,
      pipe ? /broken pipe/ : /host timed out/,
      "accepted a command past its deadline",
    );
    await turn();
    if (pipe) child[mode].emit("error", new Error("broken pipe"));
    else {
      if (mode === "idle") {
        child.stdout.write("IDLE 101\n");
        child.emit("close", 0, null);
      } else if (mode === "late") child.emit("exit", 0, null);
      await expireTimer(1_200_000);
      if (mode === "late") {
        await turn();
        child.emit("close", 0, null);
      }
    }
    await check;
    assert.equal(stops, 1);
    assert.deepEqual(kills, child.exitCode === null ? ["SIGKILL"] : []);
    assert.equal(released, mode === "idle" ? 0 : 1);
    assert.equal(child.stdout.destroyed, mode !== "idle");
    assert.equal(child.stderr.destroyed, mode !== "idle");
    idle.resolve(0);
  }
}
