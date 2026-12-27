import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchBuildInfo } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchBuildInfo";
import { authorWatchCompiler } from "../../internal/authorWatchCompiler";

/**
 * Verifies that only a command which needs private state opens it (#3533).
 *
 * 1. Count new state directories and environment reads on two resident emits.
 * 2. Break the host, recover and replace it. Check removal before the first
 *    request and leave a file to detect another removal on the next request.
 * 3. Break the replacement and decline on restart. Only consecutive commands with
 *    no intervening writer may share incremental state.
 * 4. Reload into a resident check. It must leave the last emit state alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch selects every command. A real private directory and file reveal allocation, reuse and removal. A getter counts launch snapshots.
 * @evidence contracts/testing.md#independent-expectations The installed host can write on any emit request, including refusal. The test records file presence at each request and command, and numbers each independent environment.
 * @evidence contracts/testing.md#distinguishing-cases Initial and repeated requests, first fallback, replacement, refusal, consecutive fallbacks and analysis have distinct ownership and launch counts.
 * @evidence contracts/testing.md#execution-ownership One in-process unit supplies the compiler and hosts. The worker owns the temporary parent and the session removes its directory.
 */
export async function test_watch_build_info_waits_for_a_fallback_command(): Promise<void> {
  const watch = authorWatchCompiler();
  const { answer, launches, requests, states } = watch;
  const probe = new WatchBuildInfo();
  try {
    const file = probe.file(watch.root, [], "check.tsbuildinfo");
    assert.ok(file);
    const parent = path.dirname(path.dirname(file));
    probe.release();
    const directories = () =>
      fs
        .readdirSync(parent)
        .filter((name) => name.startsWith("ttsc-watch-check-"));
    const before = new Set(directories());
    const created = () => directories().filter((name) => !before.has(name));
    answer.host = { programFiles: [watch.a] };
    answer.status = 0;
    await watch.run();
    await watch.run();
    assert.deepEqual(
      [created().length, watch.reads()],
      [0, 1],
      "resident success prepared fallback state",
    );
    assert.deepEqual(launches, ["host 1"]);

    answer.host = new Error("transport failed");
    await watch.run();
    const state = states[0]!.file;
    assert.equal(path.basename(state), "emit.tsbuildinfo");
    assert.deepEqual(created(), [path.basename(path.dirname(state))]);
    assert.ok(fs.existsSync(state));
    answer.host = { programFiles: [watch.a] };
    await watch.run();
    assert.equal(requests.at(-1), false, "writer saw the old state");
    assert.equal(fs.existsSync(state), false);
    fs.writeFileSync(state, "detect repeated removal");
    await watch.run();
    assert.ok(fs.existsSync(state), "removed inactive state again");
    fs.rmSync(state);
    assert.deepEqual(launches, ["host 1", "emit 2", "host 3"]);
    assert.equal(watch.reads(), 3);

    const replace = () => watch.run({ complete: true }, { outDir: "other" });
    await replace();
    await replace();
    assert.equal(watch.reads(), 4);
    answer.host = new Error("transport failed");
    await replace();
    assert.ok(fs.existsSync(state));
    answer.host = { declined: true };
    await replace();
    assert.equal(requests.at(-1), false, "refusing host saw old state");
    await replace();
    assert.deepEqual(launches.slice(3), [
      "host 4",
      "emit 5",
      "host 6",
      "emit 7",
      "emit 8",
    ]);
    assert.deepEqual(states, [
      { file: state, reused: false },
      { file: state, reused: false },
      { file: state, reused: false },
      { file: state, reused: true },
    ]);

    answer.host = { programFiles: [watch.a] };
    await watch.run({ reload: true }, { emit: false });
    await watch.run({ complete: true }, { emit: false });
    assert.deepEqual(requests.slice(-2), [true, true]);
    assert.equal(watch.reads(), 9);
    await watch.run();
    assert.equal(requests.at(-1), false);
    assert.equal(watch.reads(), 10);
    await watch.close();
    assert.deepEqual(created(), []);
  } finally {
    probe.release();
    await watch.close();
  }
}
