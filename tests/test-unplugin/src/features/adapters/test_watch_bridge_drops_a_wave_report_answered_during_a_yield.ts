import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { createScriptedTimers } from "../../internal/createScriptedTimers";

/**
 * Verifies the bridge drops a wave's report only when a delivery answered it.
 *
 * A new delivery can answer a changed condition while a large wave yields. The
 * old registration's delayed report must not resurrect its owed signal. A
 * bridge that observes the project again without a compile answers nothing, and
 * must not lose the report.
 *
 * 1. Delete an early and a late input of one large wave, and require that the wave
 *    yields before it reports. Register the first record during the yield with
 *    current evidence, with stale evidence or not at all.
 * 2. When the late condition is owed, require that only the current evidence
 *    settled the first record.
 * 3. Observe a project again without a compile during the yield, with and without
 *    an edit, and require the report of the edit alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge observes deleted files through its actual observer and writes actual records. A current replacement during the first yield must leave its record unowed and unmoved after the wave finishes; unchanged and stale-registration controls must still be signalled.
 * @evidence contracts/testing.md#independent-expectations Literal file-existence predicates describe the disk before and after deletion. A changed final padding condition, not owed at the yield and owed later, establishes that the wave yielded and completed, independently of its internal quota; record signal zero and owed false express a delivery that already answered the change.
 * @evidence contracts/testing.md#distinguishing-cases Current post-event evidence contrasts with no replacement and stale evidence under the old token. All three use the same large native wave and complete before aggregate failure reporting, so dropping every delayed report cannot pass. Each observation without a compile runs with and without an edit, so owing every run cannot pass either.
 * @evidence contracts/testing.md#execution-ownership This source unit invokes the real bridge and observer with supported quiet watch/poll capabilities over temporary files and records. It launches no native host or producer; finally closes each bridge and clears its timers.
 */
export async function test_watch_bridge_drops_a_wave_report_answered_during_a_yield(): Promise<void> {
  const failures: unknown[] = [];
  for (const mode of ["answered", "unanswered", "stale"] as const) {
    const root = TestProject.createProject({
      "first.ts": "first",
      "last.ts": "last",
    });
    const first = path.join(root, "first.ts");
    const last = path.join(root, "last.ts");
    const record = projectRecordFile(
      path.join(root, ".ttsc"),
      path.join(root, "tsconfig.json"),
    );
    const padding = projectRecordFile(
      path.join(root, ".ttsc"),
      path.join(root, "padding.json"),
    );
    for (const file of [record, padding])
      writeProjectRecordFile(file, {
        compilerArguments: captureCompilerArguments(
          resolveCompilerEnvironment(),
        ),
        inputs: {},
        membership: null,
        root,
        signal: 0,
        tsconfig: first,
      });
    const input = (file: string, exists: boolean) => ({
      file,
      evidence: {
        identity: file,
        missing: !exists,
        state: {
          codec: "predicates" as const,
          observation: { fileExists: exists },
        },
      },
    });
    let emit!: (event: string, file: string | null) => void;
    const bridge = openHostWatchBridge(root, {
      caseSensitive: () => true,
      poll: () => ({ close: () => undefined }),
      watch: (_root, listener) => {
        emit = listener;
        return { close: () => undefined };
      },
    });
    try {
      const old = bridge.begin();
      bridge.register(record, [input(first, true)], false, old);
      bridge.register(
        padding,
        [
          ...Array.from({ length: 200 }, (_, i) =>
            input(path.join(root, `absent-${i}.ts`), false),
          ),
          input(last, true),
        ],
        false,
        old,
      );
      fs.unlinkSync(first);
      fs.unlinkSync(last);
      emit("change", path.join(root, "ALIAS~1.TS"));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(bridge.owes(padding), false, "the wave yields");
      if (mode === "answered")
        bridge.register(record, [input(first, false)], false, bridge.begin());
      if (mode === "stale")
        bridge.register(record, [input(first, true)], false, old);
      await waitFor(
        () => bridge.owes(padding),
        "the final changed condition completes the wave",
      );
      assert.equal(bridge.owes(record), mode !== "answered", mode);
      if (mode === "answered")
        assert.equal(
          readProjectRecordFile(record)?.signal,
          0,
          "a completed delivery cannot acquire an old signal",
        );
    } catch (error) {
      failures.push(new Error(mode, { cause: error }));
    } finally {
      await bridge.close();
    }
  }
  for (const observed of ["recorded", "vanished"] as const)
    for (const edited of [true, false])
      try {
        await assertObservedAgain(observed, edited);
      } catch (error) {
        failures.push(
          new Error(`${observed}, edited: ${edited}`, { cause: error }),
        );
      }
  if (failures.length !== 0)
    throw new AggregateError(failures, "yielded bridge acknowledgments");
}

/**
 * The bridge observes a project again without a compile during the yield. An
 * input the module reads changed before, and its report still waits for the end
 * of the wave.
 *
 * @param observed Whether another compiler `recorded` the state of a file that
 *   no module reads, or that file `vanished`.
 * @param edited Whether the input changed. Otherwise nothing may be owed.
 */
async function assertObservedAgain(
  observed: "recorded" | "vanished",
  edited: boolean,
): Promise<void> {
  const root = TestProject.createProject({
    "last.ts": "last",
    "module.ts": "module",
    "read.ts": "read",
    ...(observed === "vanished" ? { "unread.ts": "unread" } : {}),
  });
  const [last, module, read, unread] = [
    "last.ts",
    "module.ts",
    "read.ts",
    "unread.ts",
  ].map((name) => path.join(root, name)) as [string, string, string, string];
  const record = projectRecordFile(
    path.join(root, ".ttsc"),
    path.join(root, "tsconfig.json"),
  );
  const padding = projectRecordFile(
    path.join(root, ".ttsc"),
    path.join(root, "padding.json"),
  );
  const input = (file: string, exists: boolean) => ({
    evidence: {
      identity: file,
      missing: !exists,
      state: {
        codec: "predicates" as const,
        observation: { fileExists: exists },
      },
    },
    file,
  });
  // The state that a compile after the arrival of `unread.ts` records.
  const recorded = [input(read, true), input(unread, true)];
  for (const [file, inputs] of [
    [record, recorded],
    [padding, []],
  ] as const)
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: Object.fromEntries(
        inputs.map(({ evidence, file }) => [file, evidence]),
      ),
      membership: null,
      root,
      signal: 0,
      tsconfig: path.join(root, "tsconfig.json"),
    });
  const timers = createScriptedTimers();
  let emit!: (event: string, file: string | null) => void;
  const bridge = openHostWatchBridge(
    root,
    {
      caseSensitive: () => true,
      later: timers.later,
      poll: () => ({ close: () => undefined }),
      watch: (_root, listener) => {
        emit = listener;
        return { close: () => undefined };
      },
    },
    false,
    undefined,
    { modules: true },
  );
  try {
    const startedAt = bridge.begin();
    bridge.register(
      record,
      [input(read, true), input(unread, observed === "vanished")],
      false,
      startedAt,
      false,
      false,
      {
        affected: (_module, changed) => changed.has(read),
        file: module,
        signal: projectSignals.ofModule(record, module),
      },
    );
    bridge.register(
      padding,
      [
        ...Array.from({ length: 200 }, (_, i) =>
          input(path.join(root, `absent-${i}.ts`), false),
        ),
        input(last, true),
      ],
      false,
      startedAt,
    );
    if (observed === "recorded") {
      fs.writeFileSync(unread, "unread");
      bridge.changed(unread);
      assert.equal(bridge.owes(record), true, "one module is to compile it");
    }
    if (edited) fs.unlinkSync(read);
    fs.unlinkSync(last);
    emit("change", path.join(root, "ALIAS~1.TS"));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    assert.equal(bridge.owes(padding), false, "the wave yields");
    if (observed === "recorded") timers.advance(1_000);
    else {
      fs.unlinkSync(unread);
      bridge.changed(unread);
    }
    await waitFor(
      () => bridge.owes(padding),
      "the final changed condition completes the wave",
    );
    assert.equal(bridge.owes(record), edited);
  } finally {
    await bridge.close();
  }
}
