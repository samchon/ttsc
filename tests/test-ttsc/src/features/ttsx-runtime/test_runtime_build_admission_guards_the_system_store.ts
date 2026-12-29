import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies the system store admits a producer and checks for a late hit.
 *
 * Refusing every lock silently skips the second lookup on each cold miss.
 *
 * 1. Acquire and release a producer. Refuse malformed and redirected paths.
 * 2. Register a waiter and release its peer during the first pause.
 * 3. Publish after a cold miss and require the reader to use those bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The real store guard controls admission, registration, retirement and two cache requests ordered by the miss notification.
 * @evidence contracts/testing.md#independent-expectations Only the first publication should compile. Its authored bytes, a new waiter file and the removal of current witness the effects.
 * @evidence contracts/testing.md#distinguishing-cases A digest, invalid names, links below a live and below an ended producer, a busy producer and one that finished before admission exercise separate decisions.
 * @evidence contracts/testing.md#execution-ownership This unit uses a temporary store and a synchronous pause callback without sleeping or launching a process.
 */
export function test_runtime_build_admission_guards_the_system_store(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-lock-"));
  const store = path.join(root, "runtime-builds");
  const lock = path.join(store, "a".repeat(64) + ".lock");
  const current = path.join(lock, "current");
  const canChange = (directory: string) =>
    systemRuntimeRunCanChange(directory, root, []);
  const held = RuntimeBuildAdmission.tryEnter(lock, canChange);
  assert.ok(held, "managed producer admission was refused");
  try {
    assert.ok(fs.existsSync(current));
    assert.equal(RuntimeBuildAdmission.tryEnter(lock, canChange), undefined);
    assert.equal(held.waited(), false);
    for (const invalid of [
      path.join(store, "a".repeat(63) + ".lock"),
      path.join(store, "g".repeat(64) + ".lock"),
      path.join(lock, "waiters"),
      path.join(lock, "retired", "waiters"),
      path.join(current, "unknown"),
      path.join(current, "waiters", "other"),
    ])
      assert.equal(canChange(invalid), false, invalid);
  } finally {
    held.release();
  }
  assert.equal(fs.existsSync(current), false);
  const target = path.join(root, "foreign");
  fs.mkdirSync(target);
  fs.symlinkSync(target, current, "junction");
  try {
    assert.equal(RuntimeBuildAdmission.tryEnter(lock, canChange), undefined);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    if (process.platform === "win32") fs.rmdirSync(current);
    else fs.unlinkSync(current);
  }
  const taken = ttsxLock(lock);
  const peer = AuthoredLock.acquire(taken);
  const waiters = path.join(current, "waiters");
  // A run writes into `waiters` of a live producer and into `observers` of one
  // that ended.
  for (const [link, pid] of [
    [waiters, process.pid],
    [path.join(current, "observers"), AuthoredLock.ABSENT_PID],
  ] as const) {
    AuthoredLock.rewriteOwner(taken, { pid });
    fs.symlinkSync(target, link, "junction");
    try {
      assert.equal(
        RuntimeBuildAdmission.enter(lock, canChange, { budgetMs: 0 }),
        undefined,
      );
      assert.deepEqual(fs.readdirSync(target), []);
    } finally {
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
    assert.equal(fs.existsSync(waiters), false);
    assert.equal(peer.owns(), true, "the producer keeps its lock");
  }
  AuthoredLock.rewriteOwner(taken, { pid: process.pid });
  const retry = RuntimeBuildAdmission.enter(lock, canChange, {
    pause: () => {
      assert.equal(fs.readdirSync(waiters).length, 1);
      assert.ok(taken.release(peer));
    },
  });
  assert.equal(retry, "retry");
  assert.equal(fs.existsSync(current), false);

  const builds: string[] = [];
  const run = (role: string): string => {
    const emitDir = path.join(root, "project", role, "fs", "entry-project");
    fs.mkdirSync(emitDir, { recursive: true });
    const output = path.join(emitDir, "main.js");
    RuntimeBuildCache.run({
      directory: store,
      canChange,
      emitDir,
      identity: () => "shared",
      admit: () => true,
      replay: () => undefined,
      onDecision: ({ reason }) => {
        if (role === "reader" && reason === "document-missing") run("writer");
      },
      build: () => {
        builds.push(role);
        fs.writeFileSync(output, role);
        return {
          status: 0,
          stdout: "",
          stderr: "",
          diagnostics: [],
          compilerObservations: {},
          emittedSources: { [output]: [path.join(root, "main.ts")] },
        };
      },
    });
    return fs.readFileSync(output, "utf8");
  };
  assert.equal(run("reader"), "writer");
  assert.deepEqual(builds, ["writer"]);
}
