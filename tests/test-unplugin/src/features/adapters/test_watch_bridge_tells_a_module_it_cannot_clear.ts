import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { projectMembershipDigest } from "../../../../../packages/unplugin/src/core/transform/project/projectMembershipDigest";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createScriptedTimers } from "../../internal/createScriptedTimers";
import { createSignalProject } from "../../internal/createSignalProject";
import { observerWaves } from "../../internal/observerWaves";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies the watch bridge asks for a compile wherever it cannot prove that a
 * change reaches no module.
 *
 * A module that runs once too often costs time. One that is never told keeps a
 * stale output until its own file changes, and nothing reports that.
 *
 * 1. Let the graph fail, and put a folder in the place of a module's signal.
 * 2. Remove the record and the signals of a project whose modules still live.
 * 3. Delete an unread file alone, and beside a new one that no compile knows.
 * 4. Read the record after the change, and after it vanished. Change a second file
 *    while the first is unanswered, and let every module stay unanswered.
 * 5. Close the bridge from the call that tells the host of a change.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge moves real signal files and records of a temporary project, and each row compares the files a host watches.
 * @evidence contracts/testing.md#independent-expectations The import relations of the project tell which module reads what. Where they cannot answer, every module or one compile has to be asked.
 * @evidence contracts/testing.md#distinguishing-cases A readable record and a deletion alone need no module, and the same change without that proof does. A project without a living module gets no new signal.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers and supplied watches. No host or process starts.
 */
export async function test_watch_bridge_tells_a_module_it_cannot_clear(): Promise<void> {
  const ledger = new TestFailureLedger();
  const passes = { modules: true, passes: true };
  const over = async (
    project: ReturnType<typeof createSignalProject>,
    host: Parameters<typeof openSignalHost>[1],
    action: (host: ReturnType<typeof openSignalHost>) => void,
  ): Promise<void> => {
    const opened = openSignalHost(project, host);
    try {
      action(opened);
    } finally {
      await opened.bridge.close();
    }
  };

  await ledger.rowAsync("a graph that fails", async () => {
    const project = createSignalProject();
    await over(project, passes, (host) => {
      host.begin();
      host.compile({
        affected: () => {
          throw new Error("no graph");
        },
        inputs: project.compile().inputs,
      });
      for (const name of project.modules) host.deliver(name);
      host.bridge.compiled(() => true);
      project.moved();
      assert.deepEqual(host.hear("loose.d.ts"), ["project"]);
    });
  });
  for (const [session, delivered] of [
    ["delivered", ["a.ts", "b.ts", "c.ts"]],
    ["restored", ["a.ts"]],
  ] as const)
    await ledger.rowAsync(
      `the refused signal of a ${session} module`,
      async () => {
        const project = createSignalProject();
        await over(
          project,
          passes,
          (host) => void host.build(...project.modules),
        );
        await over(project, passes, (host) => {
          host.build(...delivered);
          project.moved();
          assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
          host.build(...delivered);
          project.moved();
          const signal = project.watched.get("b.ts")!;
          project.watched.delete("b.ts");
          fs.rmSync(signal);
          fs.mkdirSync(signal);
          assert.deepEqual(host.hear("types.d.ts"), ["project"]);
        });
      },
    );

  for (const living of [true, false])
    await ledger.rowAsync(
      `removed records, a living module: ${living}`,
      async () => {
        const project = createSignalProject();
        const signal = project.watched.get("project")!;
        const module = project.watched.get("a.ts")!;
        await over(project, passes, ({ bridge }) => {
          const startedAt = bridge.begin();
          projectSignals.ensure(module, project.source("a.ts"));
          bridge.register(
            project.record,
            project.compile().inputs,
            false,
            startedAt,
            false,
            false,
            { file: project.source("a.ts"), signal: module },
          );
          bridge.compiled(() => true);
          projectSignals.remove(project.record);
          fs.rmSync(project.record);
          if (!living) fs.rmSync(project.source("a.ts"));
          bridge.changed(project.edit("types.d.ts"));
          assert.equal(fs.existsSync(signal), living);
        });
      },
    );

  /** The members of `src`, as a compile records them. */
  const membership = (project: ReturnType<typeof createSignalProject>) => {
    const file = path.join(project.root, "src");
    const policy = PERMISSIVE_PROJECT_MEMBERSHIP_POLICY;
    const { directories } = walkProjectInputs(file, undefined, policy);
    return {
      evidence: {
        identity: file,
        missing: false,
        state: {
          codec: "membership",
          digest: projectMembershipDigest(policy, directories),
          directories: directories.map((directory) => directory.path),
          policy,
        },
      },
      file,
    } satisfies TtscWatchInput;
  };
  for (const joined of [false, true])
    await ledger.rowAsync(`a deleted file, a new one: ${joined}`, async () => {
      const project = createSignalProject();
      await over(project, passes, (host) => {
        host.begin();
        const { affected, inputs } = project.compile();
        host.compile({ affected, inputs: [...inputs, membership(project)] });
        for (const name of project.modules) host.deliver(name);
        host.bridge.compiled(() => true);
        project.moved();
        fs.unlinkSync(project.source("loose.d.ts"));
        if (joined) fs.writeFileSync(project.source("new.ts"), "export {};\n");
        host.bridge.changed(project.source("loose.d.ts"));
        assert.deepEqual(project.moved(), []);
        assert.deepEqual(host.advance(1_000), joined ? ["a.ts"] : []);
      });
    });

  for (const present of [true, false])
    await ledger.rowAsync(
      `an unread change, a record: ${present}`,
      async () => {
        const project = createSignalProject();
        await over(project, passes, (host) => {
          host.build(...project.modules);
          project.moved();
          assert.deepEqual(host.hear("loose.d.ts"), []);
          // Another process compiled the change and recorded it.
          project.state(project.compile().inputs);
          if (!present) fs.rmSync(project.record);
          assert.deepEqual(host.advance(1_000), present ? [] : ["a.ts"]);
        });
      },
    );
  await ledger.rowAsync("a second change before the answer", async () => {
    const project = createSignalProject();
    await over(project, passes, (host) => {
      host.build(...project.modules);
      project.moved();
      assert.deepEqual(host.hear("loose.d.ts"), []);
      assert.deepEqual(host.hear("global.d.ts"), ["b.ts", "c.ts"]);
      assert.deepEqual(host.advance(50), ["project"], "a is owed its run too");
    });
  });
  await ledger.rowAsync("no module that answers", async () => {
    const project = createSignalProject();
    await over(project, { modules: true }, (host) => {
      host.begin();
      for (const name of project.modules) host.deliver(name);
      host.advance(0);
      assert.deepEqual(host.hear("loose.d.ts"), []);
      assert.deepEqual(host.advance(1_000), ["a.ts"]);
      assert.deepEqual(host.advance(4_000), ["a.ts", "b.ts"]);
      assert.deepEqual(host.advance(16_000), ["project"], "all three");
      assert.deepEqual(host.advance(64_000), ["project"], "all three again");
    });
  });

  await ledger.rowAsync("a host that closes when it is told", async () => {
    const project = createSignalProject();
    const other = projectRecordFile(
      path.join(project.root, ".ttsc"),
      path.join(project.root, "tsconfig.other.json"),
    );
    fs.copyFileSync(project.record, other);
    const records = [project.record, other];
    const read = () => records.map((file) => fs.readFileSync(file, "utf8"));
    const timers = createScriptedTimers();
    const events: ((type: string, file: string) => void)[] = [];
    const closing: Promise<void>[] = [];
    const bridge = openHostWatchBridge(
      project.root,
      {
        caseSensitive: () => true,
        later: timers.later,
        poll: () => ({ close: () => undefined }),
        watch: (_root, listener) => {
          events.push(listener);
          return { close: () => undefined };
        },
      },
      false,
      () => void closing.push(bridge.close()),
    );
    try {
      const startedAt = bridge.begin();
      const { inputs } = project.compile();
      for (const record of records)
        bridge.register(record, inputs, false, startedAt);
      bridge.compiled();
      const before = read();
      events[0]!("change", project.edit("types.d.ts"));
      await observerWaves();
      const after = read();
      assert.equal(
        after.filter((text, index) => text !== before[index]).length,
        1,
        "the project after the close is not told",
      );
      assert.notEqual(closing.length, 0);
      timers.advance(3_600_000);
      assert.deepEqual(read(), after, "a closed bridge repeats nothing");
    } finally {
      await bridge.close();
      await Promise.all(closing);
    }
  });
  ledger.throwIfFailed("a module was not told of a change");
}
