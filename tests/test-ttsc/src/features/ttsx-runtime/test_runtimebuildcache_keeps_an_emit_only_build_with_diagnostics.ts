import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies an emit-only build that completed with a diagnostic is stored and
 * restored with its status and diagnostics, as a rejected check is with its
 * verdict, while a checked failure, a crashed build and an empty one are never
 * stored.
 *
 * Ttsx serves an emit-only dependency's JavaScript whatever its diagnostics
 * say, but the store refused every nonzero status, so such a dependency
 * compiled completely in every run (samchon/ttsc#2159).
 *
 * 1. Run an emit-only request whose producer completes with status 2 and a
 *    diagnostic twice over the same inputs: require one producer start and the
 *    original status, diagnostics and stderr from the restore.
 * 2. Change its input: require a new producer start.
 * 3. Run the same producer twice as a checked request, as a crashed emit-only
 *    build and as an emit-only build that wrote nothing: require a start each
 *    time.
 * 4. Reject a check twice, then once with another input: its verdict is replayed
 *    without an output, and only the changed input checks again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production RuntimeBuildCache.run stores and restores real output files and documents; producer starts are counted in the producer.
 * @evidence contracts/testing.md#independent-expectations The authored status, diagnostic and stderr are the oracle for the restore; the counts follow from which requests may be stored.
 * @evidence contracts/testing.md#distinguishing-cases An emit-only request against a checked one with the same result, a normal completion against a crash, written output against none, and an unchanged input against a changed one.
 * @evidence contracts/testing.md#execution-ownership Owns one temporary root and removes it; the producer is an in-process function, so no process starts.
 */
export function test_runtimebuildcache_keeps_an_emit_only_build_with_diagnostics(): void {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "ttsx-runtime-diagnostic-"),
  );
  const diagnostic = {
    file: path.join(root, "main.ts"),
    category: "error" as const,
    code: 2322,
    line: 1,
    character: 14,
    messageText: "Type 'string' is not assignable to type 'number'.",
  };
  const emitOnly = (result: TtscBuildResult) =>
    result.status === 0 || result.processCompletedNormally === true;
  let serial = 0;
  try {
    const request = (props: {
      input: string;
      storable?: (result: TtscBuildResult) => boolean;
      completed?: boolean;
      writes?: boolean;
      counter: { starts: number };
    }) => {
      const emitDir = path.join(root, `emit-${serial++}`);
      fs.mkdirSync(emitDir);
      const output = path.join(emitDir, "main.js");
      return RuntimeBuildCache.run({
        directory: path.join(root, "cache"),
        emitDir,
        identity: () => props.input,
        replay: () => undefined,
        ...(props.storable === undefined ? {} : { storable: props.storable }),
        admit: () => true,
        build: () => {
          props.counter.starts++;
          if (props.writes !== false)
            fs.writeFileSync(output, "exports.value = 1;\n");
          return {
            status: 2,
            processCompletedNormally: props.completed !== false,
            diagnostics: [diagnostic],
            stdout: "",
            stderr: "main.ts(1,14): error TS2322\n",
            emittedSources:
              props.writes === false
                ? {}
                : { [output]: [path.join(root, "main.ts")] },
            compilerObservations: {},
          };
        },
      });
    };

    const stored = { starts: 0 };
    request({ input: "emit-only", storable: emitOnly, counter: stored });
    const restored = request({
      input: "emit-only",
      storable: emitOnly,
      counter: stored,
    });
    assert.equal(stored.starts, 1, "an unchanged emit-only build is restored");
    assert.equal(restored.status, 2);
    assert.deepEqual(restored.diagnostics, [diagnostic]);
    assert.equal(restored.stderr, "main.ts(1,14): error TS2322\n");
    request({ input: "edited", storable: emitOnly, counter: stored });
    assert.equal(stored.starts, 2, "a changed input builds again");

    for (const [name, props] of [
      ["a checked build", { input: "checked" }],
      [
        "a crashed build",
        { input: "crashed", storable: emitOnly, completed: false },
      ],
      ["an empty build", { input: "empty", storable: emitOnly, writes: false }],
    ] as const) {
      const counter = { starts: 0 };
      request({ ...props, counter });
      request({ ...props, counter });
      assert.equal(counter.starts, 2, `${name} is never stored`);
    }

    // A rejected check has a verdict and no output. No program runs after it,
    // so its publication cannot wait for one.
    let checks = 0;
    const reject = (input: string): void => {
      const emitDir = path.join(root, `emit-${serial++}`);
      fs.mkdirSync(emitDir);
      const rejected = RuntimeBuildCache.run({
        directory: path.join(root, "cache"),
        emitDir,
        bundle: true,
        identity: () => input,
        replay: () => undefined,
        admit: () => true,
        storable: (result) => result.checkFailed === true,
        defer: () => assert.fail("no program runs after a rejected check"),
        build: () => {
          checks++;
          return {
            checkFailed: true,
            processCompletedNormally: true,
            status: 1,
            diagnostics: [],
            stdout: "",
            stderr: "dependency rejected",
            compilerObservations: {},
          };
        },
      });
      assert.deepEqual(
        [rejected.checkFailed, rejected.status, rejected.stderr],
        [true, 1, "dependency rejected"],
      );
      assert.deepEqual(fs.readdirSync(emitDir), []);
    };
    reject("rejected");
    reject("rejected");
    assert.equal(checks, 1, "a rejected check is replayed");
    reject("rejected after an edit");
    assert.equal(checks, 2, "a changed input checks again");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
