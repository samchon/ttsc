import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { PassThrough } from "node:stream";
import { compileFunction } from "node:vm";
import ts from "ts-legacy";

import type { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies failed measurements release their sampler and deadline (#3322).
 *
 * 1. Refuse a launch before and after returning a process handle.
 * 2. Reject an idle read a turn before close and fail sampler shutdown.
 * 3. Expire a live deadline and compare measured and unobserved runs.
 *
 * @evidence contracts/testing.md#behavioral-verification The installation runs against local process streams and a sampler. Advancing the unit timers exposes any remaining kill deadline.
 * @evidence contracts/testing.md#independent-expectations Every observed launch acquires one sampler. The idle snapshot sees 13 MiB native and a 31 MiB peak before shutdown reports 80 MiB.
 * @evidence contracts/testing.md#distinguishing-cases A child error skips normal close. A failed reading follows a successful start. Shutdown can fail alone or during another failure.
 * @evidence contracts/testing.md#execution-ownership The unit loads a private runner with local dependencies. It never starts a process, changes a global or replaces a timer.
 */
export async function test_benchmark_release_retires_failed_commands(): Promise<void> {
  const file = path.join(
    TestProject.WORKSPACE_ROOT,
    "benchmarks/performance/src/TtscBenchmarkPerformanceReleaseInstallation.ts",
  );
  const javascript = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const require = createRequire(file);
  const launch = new Error("launch failed");
  const idle = new Error("idle read failed");
  const shutdown = new Error("shutdown failed");
  const load = compileFunction(javascript, ["exports", "require"]);
  const root = TestProject.tmpdir("release-");
  const run = async (
    mode:
      | "error"
      | "throw"
      | "idle"
      | "exit"
      | "stop"
      | "timeout"
      | "success"
      | "time",
  ) => {
    const observed = mode !== "time";
    const followed: number[] = [];
    const excluded: number[][] = [];
    let starts = 0;
    let stops = 0;
    const kills: string[] = [];
    const sampler = {
      peak: 31,
      follow: (pid: number) => followed.push(pid),
      now: async (pids: number[]) => {
        excluded.push(pids);
        if (mode === "idle") throw idle;
        return 13;
      },
      stop: async () => {
        ++stops;
        if (mode === "stop" || mode === "error" || mode === "exit")
          throw shutdown;
        return 80;
      },
    };
    const spawn = () => {
      if (mode === "throw") throw launch;
      const child = Object.assign(new EventEmitter(), {
        pid: mode === "error" ? undefined : 101,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: (signal: string) => {
          kills.push(signal);
          if (mode === "timeout") child.emit("close", null, signal);
        },
      });
      queueMicrotask(() => {
        if (mode === "error") {
          child.emit("error", launch);
          return;
        }
        if (mode === "timeout") return;
        child.stdout.emit("data", "IDLE 101 ");
        child.stdout.emit("data", "202\n");
        child.stderr.emit("data", "diagnostic");
        setImmediate(() => child.emit("close", mode === "exit" ? 2 : 0));
      });
      return child;
    };
    const entry = {} as {
      TtscBenchmarkPerformanceReleaseInstallation: typeof Installation;
    };
    load(entry, (id: string) => {
      if (id === "node:child_process") return { spawn };
      if (id === "./TtscBenchmarkPerformanceReleaseMemory.ts")
        return {
          TtscBenchmarkPerformanceReleaseMemory: {
            ready: async () => {
              ++starts;
              return sampler;
            },
          },
        };
      // The constructor's installer and package helpers are never used.
      if (id.startsWith("./")) return {};
      return require(id);
    });
    const installation: Installation = Object.assign(
      Object.create(entry.TtscBenchmarkPerformanceReleaseInstallation.prototype),
      { root },
    );
    const result = installation.run("candidate", "plain", ["host"], observed);
    if (mode === "success" || mode === "time") {
      const report = await result;
      assert.equal(report.stdout, "IDLE 101 202\n");
      assert.equal(report.peak, observed ? 31 : undefined);
      assert.equal(report.native, observed ? 13 : undefined);
      assert.deepEqual(excluded, observed ? [[101, 202]] : []);
    } else if (mode === "timeout") {
      const failed = assert.rejects(result, /host ended with SIGKILL/);
      await expireTimer(1_200_000);
      await failed;
    } else if (mode === "exit")
      await assert.rejects(result, /host ended with 2[\s\S]*diagnostic/);
    else {
      const reason =
        mode === "idle" ? idle : mode === "stop" ? shutdown : launch;
      await assert.rejects(result, (error) => error === reason);
    }
    expireAllTimers();
    assert.deepEqual(
      { starts, stops, kills },
      {
        starts: Number(observed),
        stops: Number(observed),
        kills: mode === "timeout" ? ["SIGKILL"] : [],
      },
      "failed launch retained benchmark resources",
    );
    assert.deepEqual(
      followed,
      observed && mode !== "error" && mode !== "throw" ? [101] : [],
    );
  };
  await run("error");
  await run("throw");
  await run("idle");
  await run("exit");
  await run("stop");
  await run("timeout");
  await run("success");
  await run("time");
}
