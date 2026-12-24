import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { createScriptedTimers } from "../../internal/createScriptedTimers";

/**
 * Verifies a bridge moves a record on its growing schedule only while the
 * host's last compile depended on it, keeps observing and moving once per
 * change a record it did not, and takes up the schedule once a compile comes to
 * depend on the record.
 *
 * The moves after a signal's first defend the host's watcher, which observes
 * only what the last compile depended on. Next runs a client, a server and an
 * edge compiler, each with a bridge that takes every record at its first pass,
 * and the edge compiler holds no module of the page's project: its bridge would
 * otherwise move the record for the rest of the session, each move running the
 * client and server compilers again. Nor may the record leave the observer:
 * `next dev` compiles a page on its first request, so no compiler depends on
 * the record at its first compile, and a tsconfig edited after the page was
 * served from the cache would be heard by nothing.
 *
 * 1. Register two records with deliveries that read the current state, and report
 *    a compile that depends on the first only.
 * 2. Create the declaration both deliveries found missing, and assert the first
 *    record moves on its schedule while the second moves exactly once.
 * 3. Report a compile that depends on both, and assert the second record does not
 *    move for the change it moved for, and moves on its schedule for the next.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Authored bridge receives injected notifications for watched and unwatched records; the watched record repeats while the unwatched record moves once, and repeats for a later change once a compile depends on it.
 * @evidence contracts/testing.md#independent-expectations
 *   Only a compiler observing a record can act on repeated signal writes. An unobserved record must remain monitored without driving other compilers indefinitely. A compile that comes to depend on it compares the moved bytes itself, so only later changes need the schedule.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Covers quiet current registrations, one shared input becoming present, watched versus unwatched schedules and an unwatched record becoming a watched dependency.
 * @evidence contracts/testing.md#execution-ownership
 *   test_watch_bridge_repeats_moves_only_for_a_record_its_host_watches calls openHostWatchBridge.register/compiled/owes, injects a shared declaration event and scripted retry timers, and owns watched/unwatched signal traces; it closes in finally without a compiler process.
 */
export async function test_watch_bridge_repeats_moves_only_for_a_record_its_host_watches(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-watch-bridge-watched-"),
  );
  const tool = path.join(root, ".ttsc");
  const listeners: ((eventType: string, file: string | null) => void)[] = [];
  const operations = {
    poll: () => ({ close: () => undefined }),
    watch: (
      _root: string,
      listener: (eventType: string, file: string | null) => void,
    ) => {
      listeners.push(listener);
      return { close: () => undefined };
    },
  };
  const declaration = path.join(root, "src", "types.d.ts");
  // A delivery that found the declaration missing, which the disk agrees with.
  const current = () => [
    {
      evidence: {
        identity: declaration,
        missing: true,
        state: {
          codec: "predicates" as const,
          observation: { fileExists: false },
        },
      },
      file: declaration,
    },
  ];
  const records = ["client", "edge"].map((name) => {
    const tsconfig = path.join(root, name, "tsconfig.json");
    const file = projectRecordFile(tool, tsconfig);
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {},
      membership: null,
      root: path.join(root, name),
      signal: 0,
      tsconfig,
    });
    return file;
  });
  const [watched, unwatched] = records as [string, string];
  const signal = (file: string) => readProjectRecordFile(file)?.signal ?? 0;
  const timers = createScriptedTimers();

  const bridge = openHostWatchBridge(root, {
    ...operations,
    later: timers.later,
  });
  try {
    bridge.register(watched, current());
    bridge.register(unwatched, current());
    bridge.compiled((record) => record === watched);
    assert.equal(signal(watched), 0, "a current registration moves nothing");
    assert.equal(signal(unwatched), 0);

    fs.mkdirSync(path.dirname(declaration), { recursive: true });
    fs.writeFileSync(declaration, "declare const value: 1;\n");
    for (const listener of listeners) listener("rename", declaration);
    await waitFor(
      () => signal(watched) === 1 && signal(unwatched) === 1,
      "the observer to hear the declaration",
    );
    timers.advance(250);
    assert.equal(
      signal(watched),
      3,
      "the record the host watches moves on its schedule",
    );
    assert.equal(
      signal(unwatched),
      1,
      "the record it does not watch is still observed, and moved once",
    );
    assert.equal(bridge.owes(unwatched), false, "a compile that reads it sees");

    bridge.compiled(() => true);
    timers.advance(50);
    assert.equal(signal(unwatched), 1, "the move it made is not repeated");
    bridge.register(unwatched, [
      {
        ...current()[0]!,
        evidence: {
          ...current()[0]!.evidence,
          missing: false,
          state: { codec: "predicates", observation: { fileExists: true } },
        },
      },
    ]);
    fs.unlinkSync(declaration);
    for (const listener of listeners) listener("rename", declaration);
    await waitFor(
      () => signal(unwatched) === 2,
      "the observer to hear the removal",
    );
    timers.advance(50);
    assert.equal(signal(unwatched), 3, "and it moves on the schedule now");
  } finally {
    await bridge.close();
  }
}
