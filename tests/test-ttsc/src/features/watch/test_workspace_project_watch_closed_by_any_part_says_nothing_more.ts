import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type Lane = "one-shot" | "resident";

/**
 * Verifies that a workspace watch which is closed while it waits for one of its
 * parts asks no part for anything more and releases every one of them once.
 *
 * A user can end the watch at any moment. A call after the end would register a
 * folder nobody closes, or report an error about a watch that is gone.
 *
 * 1. Run two cycles over three projects without an end and count the calls. A
 *    project is edited in between, one leaves, and one is a link that is
 *    pointed elsewhere.
 * 2. Repeat them once for each of these calls and close the watch inside it. After
 *    the end only the calls that release a part or end its build may follow.
 * 3. Do the same where the call also fails: nobody is told of the failure.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch runs its cycles, settlements and shutdown. Every call to its parts and its owner is recorded in order.
 * @evidence contracts/testing.md#independent-expectations The rule names no position: whatever call the end falls into, the calls that may follow are the same three. Each part that was opened has to be released once.
 * @evidence contracts/testing.md#distinguishing-cases Every call of both lanes is one case, with and without its own failure. The uninterrupted run has to reach every kind of call, so no kind is left out unnoticed.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches, and owns the folders and the link. No process, thread or watcher starts.
 */
export async function test_workspace_project_watch_closed_by_any_part_says_nothing_more(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "a/tsconfig.json": "{}",
      "b/tsconfig.json": "{}",
      "first/tsconfig.json": "{}",
      "second/tsconfig.json": "{}",
      "tsconfig.json": "{}",
    }),
  );
  const ledger = new TestFailureLedger();
  for (const lane of ["resident", "one-shot"] as const) {
    // 1.
    let whole: string[] = [];
    await ledger.rowAsync(`${lane}: without an end`, async () => {
      const { calls, open } = await run(root, lane);
      whole = calls;
      assert.deepEqual(
        [...new Set(calls.map((call) => call.split(" ")[1]))].sort(),
        [
          "begin",
          "check",
          "close",
          "descriptors",
          "end",
          "follow",
          "inputs",
          ...(lane === "resident" ? ["leave"] : []),
          "plugins",
          "refresh",
        ],
      );
      assert.deepEqual(open, []);
    });

    // 2 and 3.
    for (const fails of [false, true])
      for (const [index, call] of whole.entries()) {
        // Releasing a part tells its own failure, and a note cannot fail.
        if (fails && / (?:begin|close|end|leave)$/.test(call)) continue;
        const name = `${lane}: closed in call ${index}, ${call}${fails ? ", which fails" : ""}`;
        await ledger.rowAsync(name, async () => {
          const { calls, open, told } = await run(root, lane, { fails, index });
          assert.equal(calls[index], call);
          assert.deepEqual(
            [
              ...calls
                .slice(index + 1)
                .filter((other) => !/ (?:close|end|leave)$/.test(other)),
              ...told,
              ...open.map((part) => `${part} stays open`),
            ],
            [],
          );
        });
      }
  }
  ledger.throwIfFailed("a closed watch went on");
}

/** Run both cycles, and close the watch inside the call of this index. */
async function run(
  root: string,
  lane: Lane,
  end?: { fails: boolean; index: number },
): Promise<{
  /** Every call of a part, in order. */
  calls: string[];
  /** What was opened and not released once. */
  open: string[];
  /** What the owner heard after the end. */
  told: string[];
}> {
  const calls: string[] = [];
  const told: string[] = [];
  const parts = new Map<string, number>();
  let ending: Promise<void> | undefined;
  let checks = 0;
  const config = (name: string): string =>
    path.join(root, name, "tsconfig.json");
  const nameOf = (options: { tsconfig?: string }): string =>
    path.basename(path.dirname(options.tsconfig!));
  const called = (call: string): void => {
    calls.push(call);
    if (end?.index !== calls.length - 1) return;
    ending = watch.close();
    if (end.fails) throw new Error("the call fails");
  };
  const tell = (what: string): void => {
    if (ending !== undefined) told.push(what);
  };
  const acquire = (kind: string): (() => void) => {
    const part = `${kind} ${parts.size}`;
    parts.set(part, 0);
    return () => void parts.set(part, parts.get(part)! + 1);
  };
  const check = async (options: RunBuildOptions): Promise<TtscBuildResult> => {
    const name = nameOf(options);
    const count = ++checks;
    called(`${name} check`);
    for (const publish of [
      () =>
        options.onDescriptorInputs?.(
          [path.join(root, `plugin-${count}.cjs`)],
          0,
        ),
      () => options.onWatchInputs?.([path.join(root, `plugin-${count}`)]),
      () =>
        options.onProjectInputs?.({
          files: [path.join(root, `${count}.json`)],
          globs: [],
          root,
        }),
    ]) {
      // A session that is closed ends its check.
      if (ending !== undefined) throw new Error("closed");
      await publish();
    }
    if (ending !== undefined) throw new Error("closed");
    return {
      diagnostics: [],
      programFiles: [path.join(root, name, `${count}.ts`)],
      status: 0,
      stderr: "",
      stdout: `${count}\n`,
    };
  };
  const hearings = new Map<string, WatchTopologyWorkerProtocol.Callbacks>();
  const watch: WorkspaceProjectWatch = new WorkspaceProjectWatch(
    {},
    {
      onChange: () => tell("a change"),
      onError: (_, error) => tell(`the error ${String(error)}`),
      onFailure: (error) => tell(`the failure ${String(error)}`),
    },
    {
      check: () => assert.fail("no cycle is synchronous"),
      checkAsync: check,
      ...(lane === "resident" && {
        createSession: () => {
          const release = acquire("session");
          let name = "";
          return {
            close: async () => {
              release();
              called(`${name} leave`);
            },
            run: (options: RunBuildOptions) => {
              name = nameOf(options);
              return check(options);
            },
          };
        },
      }),
      createTopology: (options, callbacks) => {
        const name = nameOf(options);
        const release = acquire("watch");
        if (ending !== undefined) told.push(`${name} is watched`);
        hearings.set(name, callbacks);
        return {
          beginBuild: () => {
            called(`${name} begin`);
            return 7;
          },
          close: async () => {
            release();
            called(`${name} close`);
          },
          endBuild: () => called(`${name} end`),
          flushNotifications: async () => {},
          followUnresolvedImports: async () => called(`${name} follow`),
          membershipRevision: 7,
          refresh: async () => called(`${name} refresh`),
          setDescriptorInputs: async () => called(`${name} descriptors`),
          setExtraInputs: async () => called(`${name} plugins`),
          setProjectInputs: async () => called(`${name} inputs`),
          whenIdle: async () => {},
        };
      },
    },
  );

  const link = path.join(root, "link");
  const point = (target: string): void => {
    if (fs.lstatSync(link, { throwIfNoEntry: false })) fs.unlinkSync(link);
    fs.symlinkSync(path.join(root, target), link, "junction");
  };
  const cycle = async (names: readonly string[]): Promise<void> => {
    await watch.checksAsync()(path.join(root, "tsconfig.json"), [
      ...names.map(config),
    ]);
    await watch.settle();
  };
  point("first");
  await cycle(["a", "b", "link"]);
  hearings.get("a")?.onInputChange({ kind: "compiler", path: "index.ts" });
  point("second");
  await cycle(["a", "link"]);
  const reached = calls.length;
  await (ending ?? watch.close());
  return {
    calls: end === undefined ? calls.slice(0, reached) : calls,
    open: [...parts]
      .filter(([, released]) => released !== 1)
      .map(([part]) => part),
    told,
  };
}
