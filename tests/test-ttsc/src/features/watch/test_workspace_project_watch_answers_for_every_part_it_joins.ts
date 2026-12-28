import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what a delegated project's checks, session and watch are told, in
 * which order, and what happens when one of them refuses.
 *
 * Each row owns one watch whose parts write into one transcript, so a dropped
 * call, a dropped argument, a changed order and an extra check all differ from
 * the authored lines. A reply that a part refuses is the word "refused".
 *
 * Every row runs even if one fails.
 *
 * 1. Both lanes ask a check and a watch for the same project with every option.
 *    One transcript per lane holds a first cycle, a changed one and a throw.
 * 2. Only inputs that moved are published again, and a check that reported none
 *    keeps those of the last one.
 * 3. A second check that differs in any one part requests a cycle, and one that
 *    differs only in its files refreshes the watch alone.
 * 4. A part that may have missed a change withdraws the completeness of every
 *    later batch, and the project is checked in every later cycle, also in one
 *    without a change of it (samchon/ttsc#2991). Once its watch tells that
 *    every part stands again, one more check loads everything and its result is
 *    repeated as before (samchon/ttsc#3642). A watch that compared every input
 *    keeps the result for one cycle, or names the edit the next check takes
 *    (samchon/ttsc#3905). If the check of a recovered project fails, the next
 *    one selects the execution again. Closing, waiting, the questions for a
 *    resident session and a terminal failure reach the part or the owner they
 *    are for. A session is asked nothing after a check that ran once in its
 *    place. A lost plugin watch requires a fresh execution. A retired
 *    registration cannot fail its replacement or use its session, even while
 *    another departing project is still closing. Retargeting a link or removing
 *    and restoring a direct config replaces stale delegations and sessions
 *    before any event arrives.
 *
 * @evidence contracts/testing.md#behavioral-verification The real WorkspaceProjectWatch runs its hooks, settle, whenIdle and close; every call it makes on its parts and its owner is compared in order.
 * @evidence contracts/testing.md#independent-expectations Transcripts are authored line by line from the documented order of registration, publication, check and hand-over.
 * @evidence contracts/testing.md#distinguishing-cases Compare resident and one-shot checks, changed and unchanged inputs, plugin and ordinary coverage loss, a comparison that reaches every input or not, a recovered project whose whole check succeeds or fails, and late callbacks and idle failures with the same events on a live registration. A direct config keeps one spelling across removal and restoration.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. Real config links live in the unit's temporary folder. No process, thread or watcher starts.
 */
export async function test_workspace_project_watch_answers_for_every_part_it_joins(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-parts-"),
  );
  const failures: Error[] = [];
  for (const [name, row] of [
    ...questions(root),
    ...cycles(root),
    ...retargeted(root),
    ...removed(root),
    ...publications(root),
    ...pluginWorkspaces(root),
    ...seconds(root),
    ...verifiedDiagnostics(root),
    ...certainty(root),
    ...owners(root),
  ])
    try {
      await row();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      failures
        .map(({ cause, message }) => `${message}: ${String(cause)}`)
        .join("\n"),
    );
}

type Rows = [name: string, row: () => Promise<void>][];
type Lane = "one-shot" | "resident";

/** What one check of a project reports. */
interface Report extends Partial<TtscBuildResult> {
  delegates?: string[];
  /**
   * What decided its plugin descriptors, in a load that began at 5; none when it
   * ended before that.
   */
  descriptors?: string[];
  /** Files its project rules read; none when it failed before it knew them. */
  inputs?: string[];
  plugins?: string[];
  laterRoots?: string[];
  pluginWorkspace?: Parameters<
    NonNullable<RunBuildOptions["onWatchInputs"]>
  >[2];
  repaired?: string[];
  throws?: boolean;
  /** Paths its workspace ownership consulted, by the lane that did. */
  workspace?: string[][];
}

/** 1. */
function questions(root: string): Rows {
  const base = { cacheDir: "cache", checkers: 3, singleThreaded: true };
  return (["resident", "one-shot"] as const).map((lane) => [
    `what the ${lane} lane asks`,
    async () => {
      const watch = open(root, lane, {}, base);
      await watch.cycle(["a"]);
      await watch.watch.settle();
      const common = {
        cacheDir: "cache",
        cwd: path.join(root, "a"),
        emit: false,
        tsconfig: watch.config("a"),
      };
      assert.deepEqual(watch.opened, [{ ...common, files: [] }]);
      // The one-shot lane checks once more after it registered the watch.
      assert.equal(watch.asked.length, lane === "resident" ? 1 : 2);
      for (const asked of watch.asked)
        assert.deepEqual(
          Object.fromEntries(
            Object.entries(asked).filter(
              ([, value]) => typeof value !== "function",
            ),
          ),
          {
            ...common,
            checkers: 3,
            quiet: true,
            reportProgramFiles: true,
            singleThreaded: true,
          },
        );
    },
  ]);
}

/** 2. */
function cycles(root: string): Rows {
  const missing: TtscBuildResult["diagnostics"] = [
    { category: "error", code: 2307, file: null, messageText: "none" },
  ];
  return [
    [
      "resident cycles",
      async () => {
        const watch = open(root, "resident", {
          a: [
            {
              descriptors: ["plugin.cjs"],
              inputs: ["rules.md"],
              plugins: ["plugin"],
            },
            { diagnostics: missing, inputs: ["rules.md"], status: 1 },
            { throws: true },
          ],
        });
        await watch.cycle(["a"]);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), [
          'a refresh [false,null,null,"reportFollows"]',
          "a begin",
          "a check {}",
          'a descriptors since 5 ["plugin.cjs"]',
          'a plugins ["plugin"]',
          'a inputs ["rules.md"]',
          "a end",
          'a refresh [true,["index.ts"],7]',
          "a follow 0",
        ]);
        watch.edit("a");
        await watch.cycle(["a"]);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), [
          "change",
          "a begin",
          'a check {"changed":["index.ts"],"complete":true}',
          'a inputs ["rules.md"]',
          "a end",
          'a refresh [true,["index.ts"],7]',
          "a follow 1",
        ]);
        watch.edit("a");
        assert.equal((await watch.cycle(["a"])).status, 2);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), [
          "change",
          "a begin",
          'a check {"changed":["index.ts"],"complete":true}',
          "a end",
          'a refresh [true,null,7,"reportFailed"]',
        ]);
      },
    ],
    [
      "one-shot cycles",
      async () => {
        const watch = open(root, "one-shot", {
          a: [
            { inputs: ["rules.md"], plugins: ["plugin"] },
            { inputs: ["rules.md"], plugins: ["plugin"] },
            { diagnostics: missing, inputs: ["rules.md"], status: 1 },
            { throws: true },
          ],
        });
        await watch.cycle(["a"]);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), [
          "a check",
          "a refresh [false]",
          'a inputs ["rules.md"]',
          'a plugins ["plugin"]',
          "a begin",
          "a check",
          "a end",
          "a follow 0",
        ]);
        watch.edit("a");
        await watch.cycle(["a"]);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), [
          "change",
          "a begin",
          "a check",
          "a end",
          'a refresh [true,["index.ts"],7]',
          "a follow 1",
        ]);
        watch.edit("a");
        assert.equal((await watch.cycle(["a"])).status, 2);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), [
          "change",
          "a begin",
          "a check",
          "a end",
          'a refresh [true,null,7,"reportFailed"]',
        ]);
      },
    ],
    [
      "a second check that throws",
      async () => {
        const watch = open(root, "one-shot", { a: [{}, { throws: true }] });
        await watch.cycle(["a"]);
        await watch.watch.settle();
        assert.deepEqual(watch.take().slice(-4), [
          "a begin",
          "a check",
          "a end",
          "error a: refused",
        ]);
        // Its result does not stand.
        await watch.cycle(["a"]);
        assert.ok(watch.take().includes("a check"));
      },
    ],
  ];
}

/** A missing direct config retains its selected spelling (#3416). */
function removed(root: string): Rows {
  return (["resident", "one-shot"] as const).map((lane) => [
    `a quiet ${lane} project reused a removed config`,
    async () => {
      const reports = (report: Report) =>
        lane === "resident" ? [report] : [report, report];
      const watch = open(path.join(root, `direct-${lane}`), lane, {
        direct: [
          ...reports({ delegates: ["old"] }),
          ...reports({ status: 2, stderr: "missing\n" }),
          ...reports({ delegates: ["new"] }),
        ],
        old: reports({ stdout: "old child\n" }),
        new: reports({ stdout: "new child\n" }),
      });
      const file = watch.config("direct");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const cycle = async (status: number, child?: string) => {
        const result = await watch.cycle(["direct", "direct"]);
        assert.equal(result.status, status);
        assert.equal(result.stderr, status ? `ttsc: ${file}\nmissing\n` : "");
        assert.equal(
          result.stdout,
          child ? `ttsc: ${watch.config(child)}\n${child} child\n` : "",
        );
        await watch.watch.settle();
        const lines = watch.take();
        const hearing = watch.hearing("direct");
        assert.deepEqual(await watch.cycle(["direct"]), result);
        await watch.watch.settle();
        assert.deepEqual(watch.take(), []);
        assert.equal(watch.hearing("direct"), hearing);
        return lines.filter((line) => line.startsWith("direct "));
      };
      try {
        fs.writeFileSync(file, "{}");
        await cycle(0, "old");
        const previous = watch.hearing("direct");
        fs.unlinkSync(file);
        const missing = await cycle(2);
        const absent = watch.hearing("direct");
        assert.notEqual(absent, previous);
        fs.writeFileSync(file, "{}");
        const restored = await cycle(0, "new");
        assert.notEqual(watch.hearing("direct"), absent);
        for (const log of [missing, restored]) {
          const closes = log.filter((line) => line === "direct close");
          assert.equal(closes.length, 1);
          if (lane === "resident")
            assert.deepEqual(log.slice(0, 2), ["direct close", "direct leave"]);
        }
      } finally {
        await watch.watch.close();
      }
    },
  ]);
}

/** The queue has already resolved this cycle's link target (#3381). */
function retargeted(root: string): Rows {
  return (["resident", "one-shot"] as const).map((lane) => [
    `a quiet ${lane} project replayed the previous link target`,
    async () => {
      const directory = path.join(root, lane);
      const reports = (report: Report) =>
        lane === "resident" ? [report] : [report, report];
      const watch = open(directory, lane, {
        link: [
          ...reports({ delegates: ["old"], status: 1 }),
          ...reports({ delegates: ["new"] }),
        ],
        new: reports({ stdout: "new child\n" }),
      });
      const link = path.dirname(watch.config("link"));
      for (const name of ["first", "second"]) {
        const config = watch.config(name);
        fs.mkdirSync(path.dirname(config), { recursive: true });
        fs.writeFileSync(config, "{}");
      }
      const select = (name: string) =>
        fs.symlinkSync(path.dirname(watch.config(name)), link, "junction");
      select("first");
      assert.equal((await watch.cycle(["link"])).status, 1);
      await watch.watch.settle();
      const previous = watch.hearing("link");
      watch.take();

      fs.unlinkSync(link);
      select("second");
      const current = await watch.cycle(["link"]);
      assert.equal(current.status, 0);
      assert.equal(current.stdout, `ttsc: ${watch.config("new")}\nnew child\n`);
      previous.onTopologyChange();
      await watch.watch.settle();
      const lines = watch.take();
      assert.ok(!lines.includes("change"));
      assert.deepEqual(lines.filter((line) => line.endsWith(" close")).sort(), [
        "link close",
        "old close",
      ]);
      if (lane === "resident") {
        assert.deepEqual(lines.slice(0, 2), ["link close", "link leave"]);
        assert.ok(lines.includes("link check {}"));
      }
      assert.notEqual(watch.hearing("link"), previous);
      assert.deepEqual(await watch.cycle(["link"]), current);
      await watch.watch.settle();
      assert.deepEqual(watch.take(), []);

      // Shutdown can precede settlement of a synchronous replacement.
      fs.unlinkSync(link);
      select("first");
      watch.watch.checks()(watch.config("consumer"), [watch.config("link")]);
      await watch.watch.close();
      const closed = watch.take();
      assert.equal(closed.filter((line) => line === "link close").length, 1);
      assert.equal(
        closed.filter((line) => line === "link leave").length,
        lane === "resident" ? 1 : 0,
      );
    },
  ]);
}

/** 3. */
function publications(root: string): Rows {
  const known: Report = {
    descriptors: ["plugin.cjs"],
    inputs: ["rules.md"],
    plugins: ["plugin"],
  };
  return (
    [
      ["the same inputs", known, []],
      [
        "other files of the descriptors",
        { ...known, descriptors: ["plugin.cjs", "rules.cjs"] },
        ['a descriptors since 5 ["plugin.cjs","rules.cjs"]'],
      ],
      [
        "no plugin",
        { ...known, descriptors: [] },
        ["a descriptors since 5 []"],
      ],
      [
        "other project inputs",
        { ...known, inputs: ["other.md"] },
        ['a inputs ["other.md"]'],
      ],
      [
        "other plugin inputs",
        { ...known, plugins: ["other"] },
        ['a plugins ["other"]'],
      ],
      ["a check that ended before it knew its inputs", {}, []],
      [
        "ownership inputs of such a check",
        { workspace: [["package.json"]] },
        ['a inputs ["rules.md","package.json"]'],
      ],
      [
        "ownership inputs of two reports",
        { ...known, workspace: [["z.json"], ["package.json"]] },
        ['a inputs ["rules.md","package.json","z.json"]'],
      ],
    ] as [string, Report, string[]][]
  ).map(([name, report, published]) => [
    name,
    async () => {
      const watch = open(root, "one-shot", {
        a: [known, known, report, report],
      });
      await watch.cycle(["a"]);
      await watch.watch.settle();
      watch.edit("a");
      watch.take();
      await watch.cycle(["a"]);
      await watch.watch.settle();
      assert.deepEqual(watch.take(), [
        "a begin",
        "a check",
        "a end",
        ...published,
        'a refresh [true,["index.ts"],7]',
        // What the watch hears moved, so the check may have read before it.
        ...(published.length === 0 ? [] : ["a begin", "a check", "a end"]),
        "a follow 0",
      ]);
    },
  ]);
}

/** Root equality alone cannot settle a native workspace (#3121). */
function pluginWorkspaces(root: string): Rows {
  const baseline = (): Report => ({
    plugins: ["plugin"],
    pluginWorkspace: { anchor: { entries: [["go.mod", "old"]] } },
  });
  return (
    [
      ["equal", baseline(), false],
      ["omitted", { plugins: ["plugin"] }, false],
      [
        "changed",
        {
          plugins: ["plugin"],
          pluginWorkspace: { anchor: { entries: [["go.mod", "new"]] } },
        },
        true,
      ],
      ["cleared", { plugins: ["plugin"], pluginWorkspace: {} }, true],
      ["repaired", { ...baseline(), repaired: ["anchor"] }, true],
      [
        "retained through a later root report",
        { ...baseline(), laterRoots: ["replacement"] },
        true,
      ],
    ] as [string, Report, boolean][]
  ).map(([name, report, publish]) => [
    `plugin workspace ${name}`,
    async () => {
      const watch = open(root, "one-shot", {
        a: [baseline(), baseline(), report, { ...report, repaired: undefined }],
      });
      await watch.cycle(["a"]);
      await watch.watch.settle();
      assert.deepEqual(watch.workspaces.splice(0), [
        [baseline().pluginWorkspace, undefined],
      ]);
      watch.edit("a");
      await watch.cycle(["a"]);
      await watch.watch.settle();
      assert.deepEqual(
        watch.workspaces,
        publish ? [[report.pluginWorkspace, report.repaired]] : [],
      );
      assert.equal(watch.asked.length, publish ? 4 : 3);
      await watch.watch.close();
    },
  ]);
}

/** 4. */
function seconds(root: string): Rows {
  return (
    [
      ["the same result", {}, []],
      ["another status", { status: 1 }, ["change"]],
      ["another output", { stdout: "found\n" }, ["change"]],
      ["another error output", { stderr: "found\n" }, ["change"]],
      ["other delegations", { delegates: ["b"] }, ["change"]],
      [
        "other files",
        { programFiles: ["index.ts", "new.ts"] },
        ['a refresh [true,["index.ts","new.ts"],7]'],
      ],
      [
        "another file",
        { programFiles: ["new.ts"] },
        ['a refresh [true,["new.ts"],7]'],
      ],
    ] as [string, Report, string[]][]
  ).map(([name, second, told]) => [
    `a second check with ${name}`,
    async () => {
      const watch = open(root, "one-shot", { a: [{}, second] });
      await watch.cycle(["a"]);
      await watch.watch.settle();
      const lines = watch.take();
      assert.deepEqual(lines.slice(lines.lastIndexOf("a end") + 1), [
        ...told,
        "a follow 0",
      ]);
      // The next cycle replays the second result without another check of A.
      const { status, stderr, stdout } = await watch.cycle(["a"]);
      const head = `ttsc: ${watch.config("a")}\n`;
      assert.deepEqual(
        [status, stderr, stdout],
        [
          second.status ?? 0,
          second.stderr === undefined ? "" : head + second.stderr,
          second.stdout === undefined ? "" : head + second.stdout,
        ],
      );
      assert.deepEqual(
        watch.take(),
        second.delegates === undefined ? [] : ["b check"],
      );
    },
  ]);
}

/** Unchanged text can accompany a new structured report (#3120). */
function verifiedDiagnostics(root: string): Rows {
  const missing = {
    category: "error",
    code: 2307,
    file: "index.ts",
    length: 4,
    messageText: "Missing module",
    start: 10,
  } as const;
  return (
    [
      ["added", [], [missing], true],
      ["removed", [missing], [], true],
      ["moved", [missing], [{ ...missing, start: 11 }], true],
      ["recoded", [missing], [{ ...missing, code: 2792 }], true],
      ["unchanged", [missing], [{ ...missing }], false],
    ] as [
      string,
      TtscBuildResult["diagnostics"],
      TtscBuildResult["diagnostics"],
      boolean,
    ][]
  ).map(([name, before, after, changed]) => [
    `verified diagnostics ${name}`,
    async () => {
      const watch = open(root, "one-shot", {
        a: [{ diagnostics: before }, { diagnostics: after }],
      });
      assert.deepEqual((await watch.cycle(["a"])).diagnostics, before);
      await watch.watch.settle();
      const lines = watch.take();
      assert.deepEqual(lines.slice(lines.lastIndexOf("a end") + 1), [
        ...(changed ? ["change"] : []),
        `a follow ${after.length}`,
      ]);
      assert.deepEqual((await watch.cycle(["a"])).diagnostics, after);
      assert.deepEqual(watch.take(), []);
      await watch.watch.close();
    },
  ]);
}

/** 5. */
function certainty(root: string): Rows {
  /** The changes told to the check two edits after something happened. */
  const later = async (watch: Watch): Promise<void> => {
    for (let count = 0; count < 2; ++count) {
      watch.edit("a");
      watch.take();
      await watch.cycle(["a"]);
      await watch.watch.settle();
    }
  };
  return (
    [
      ["nothing was lost", [], () => {}, [], true],
      [
        "an input nobody can watch",
        [],
        (watch) => watch.hearing("a").onProjectInputWatchUnavailable!(["docs"]),
        ['unavailable ["docs"]'],
        false,
      ],
      [
        "a report the watch refused",
        ["a refresh true"],
        () => {},
        ["error a: refused"],
        false,
      ],
      [
        "imports the watch refused",
        ["a follow"],
        () => {},
        ["error a: refused"],
        false,
      ],
    ] as [string, string[], (watch: Watch) => void, string[], boolean][]
  )
    .map(([name, refusals, act, told, complete]): Rows[number] => [
      name,
      async () => {
        const watch = open(root, "resident", {}, {}, refusals);
        await watch.cycle(["a"]);
        await watch.watch.settle();
        act(watch);
        assert.deepEqual(
          watch.take().filter((line) => /^(error|unavailable) /.test(line)),
          told,
        );
        await later(watch);
        assert.equal(
          watch.take().find((line) => line.startsWith("a check")),
          `a check ${JSON.stringify(
            complete
              ? { changed: ["index.ts"], complete }
              : { invalidate: true, changed: ["index.ts"] },
          )}`,
        );
        await watch.cycle(["a"]);
        assert.deepEqual(
          watch.take().filter((line) => line.startsWith("a check")),
          complete ? [] : ['a check {"invalidate":true}'],
          "the old result stands only for a watch that missed nothing",
        );
      },
    ])
    .concat([
      [
        "lost plugin coverage in a delegated project",
        async () => {
          const watch = open(root, "resident");
          await watch.cycle(["a", "b"]);
          await watch.watch.settle();
          const a = watch.hearing("a");
          a.onError(watch.config("a"), new Error("lost plugin"), true);
          a.onError(watch.config("a"), new Error("lost source"));
          for (let turn = 0; turn < 2; ++turn) {
            watch.take();
            watch.edit("b");
            await watch.cycle(["a", "b"]);
            await watch.watch.settle();
            assert.deepEqual(
              watch.take().filter((line) => line.includes(" check ")),
              [
                'a check {"reload":true}',
                'b check {"changed":["index.ts"],"complete":true}',
              ],
            );
          }
          await watch.watch.close();
        },
      ],
      [
        "a delegated project whose watches stand again",
        async () => {
          const watch = open(root, "resident");
          const checks = async (): Promise<string[]> => {
            watch.take();
            await watch.cycle(["a"]);
            await watch.watch.settle();
            return watch.take().filter((line) => line.startsWith("a check"));
          };
          await checks();
          const hearing = watch.hearing("a");
          hearing.onError(watch.config("a"), new Error("lost source"));
          assert.deepEqual(await checks(), ['a check {"invalidate":true}']);
          hearing.onCovered!();
          assert.deepEqual(await checks(), ['a check {"invalidate":true}']);
          assert.deepEqual(
            await checks(),
            [],
            "a recovered project kept its loss",
          );
          watch.edit("a");
          assert.deepEqual(await checks(), [
            'a check {"changed":["index.ts"],"complete":true}',
          ]);
          await watch.watch.close();
        },
      ],
      [
        "a delegated project whose watch compares its inputs",
        async () => {
          const watch = open(root, "resident");
          const checks = async (): Promise<string[]> => {
            watch.take();
            await watch.cycle(["a"]);
            await watch.watch.settle();
            return watch.take().filter((line) => line.startsWith("a check"));
          };
          await checks();
          const lost = new Error("lost plugin");
          watch.hearing("a").onError(watch.config("a"), lost, true);
          watch.compares.set("a", true);
          assert.deepEqual(await checks(), [], "nothing moved");
          watch.edit("a");
          assert.deepEqual(await checks(), [
            'a check {"changed":["index.ts"],"complete":true}',
          ]);
          assert.deepEqual(await checks(), []);
          watch.compares.set("a", false);
          for (let turn = 0; turn < 2; ++turn)
            assert.deepEqual(await checks(), ['a check {"reload":true}']);
          await watch.watch.close();
        },
      ],
      [
        "a recovered project whose whole check failed",
        async () => {
          const watch = open(root, "resident", { a: [{}, { throws: true }] });
          const told: string[][] = [];
          for (let turn = 0; turn < 4; ++turn) {
            watch.take();
            await watch.cycle(["a"]);
            await watch.watch.settle();
            told.push(
              watch.take().filter((line) => line.startsWith("a check")),
            );
            if (turn !== 0) continue;
            const hearing = watch.hearing("a");
            hearing.onError(watch.config("a"), new Error("lost source"));
            hearing.onCovered!();
          }
          assert.deepEqual(told, [
            ["a check {}"],
            ['a check {"invalidate":true}'],
            ['a check {"reload":true}'],
            [],
          ]);
          await watch.watch.close();
        },
      ],
      [
        // The cycle that registers after its check, before resident ones follow.
        "a late registration that was refused",
        async () => {
          const watch = open(root, "resident", {}, {}, ["a refresh false"]);
          watch.watch.checks()(watch.config("consumer"), [watch.config("a")]);
          await watch.watch.settle();
          assert.equal(watch.take().at(-1), "error a: refused");
          await later(watch);
          assert.equal(
            watch.take().find((line) => line.startsWith("a check")),
            'a check {"invalidate":true,"changed":["index.ts"]}',
          );
        },
      ],
    ]);
}

/** 6. */
function owners(root: string): Rows {
  return [
    [
      "an evicted project cannot speak for its replacement",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a"]);
        await watch.watch.settle();
        const old = watch.hearing("a");
        const stale = watch.asked[0]!.onStaleWatchInputs!;
        const release = watch.hold("a");
        const evicting = watch.watch.settle();
        old.onInputChange({ kind: "compiler", path: "gone.ts" });
        old.onTopologyChange();
        release();
        await evicting;
        assert.ok(!watch.take().includes("change"));
        await watch.cycle(["a"]);
        await watch.watch.settle();
        watch.take();
        stale();
        old.onTopologyChange();
        old.onError(watch.config("a"), new Error("late"));
        old.onFailure(new Error("late"));
        old.onProjectInputWatchUnavailable!(["gone"]);
        assert.equal(await old.onRepeatedRewrite!("gone.ts"), "unknown");
        assert.equal(await old.onMembershipCandidates!(["gone.ts"]), "unknown");
        assert.equal(await old.onUnresolvedLookups!(), undefined);
        assert.deepEqual(watch.take(), []);
        watch.edit("a");
        watch.hearing("a").onFailure(new Error("current"));
        assert.deepEqual(watch.take(), ["change", "failure current"]);
        await watch.watch.close();
      },
    ],
    [
      "all departed projects stop delivering before the first close",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a", "b"]);
        await watch.watch.settle();
        const old = watch.hearing("b");
        const release = watch.hold("a");
        watch.take();
        const evicting = watch.watch.settle();
        await new Promise((resolve) => setImmediate(resolve));
        const during = watch.take();
        old.onInputChange({ kind: "compiler", path: "late.ts" });
        old.onFailure(new Error("late"));
        const late = watch.take();
        release();
        await evicting;
        await watch.watch.close();
        assert.ok(during.includes("a close"));
        assert.ok(!during.includes("a leave"));
        assert.deepEqual(late, [], "an evicted project still delivered");
        assert.deepEqual([...during, ...watch.take()].sort(), [
          "a close",
          "a leave",
          "b close",
          "b leave",
        ]);
      },
    ],
    [
      "an evicted project's rejected idle wait",
      async () => {
        const watch = open(root, "resident", {}, {}, ["a idle", "b idle"]);
        await watch.cycle(["a"]);
        await watch.watch.settle();
        const release = watch.hold("a");
        const waiting = watch.watch.whenIdle();
        const evicting = watch.watch.settle();
        release();
        await Promise.all([waiting, evicting]);
        await watch.cycle(["b"]);
        await watch.watch.settle();
        await assert.rejects(watch.watch.whenIdle(), /refused/);
        await watch.watch.close();
      },
    ],
    [
      "shutdown joins the evicted session",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a"]);
        await watch.watch.settle();
        watch.take();
        const release = watch.hold("a");
        const evicting = watch.watch.settle();
        const first = watch.watch.close();
        const second = watch.watch.close();
        let finished = 0;
        const answers = [first, second].map((answer) =>
          answer.then(() => ++finished),
        );
        await new Promise((resolve) => setImmediate(resolve));
        const before = [finished, watch.take()];
        release();
        await Promise.all([evicting, ...answers]);
        assert.deepEqual(before, [0, ["a close"]]);
        assert.deepEqual(watch.take(), ["a leave"]);
        assert.equal(finished, 2);
      },
    ],
    [
      "shutdown joins thrown and rejected closes",
      async () => {
        const watch = open(root, "resident", {}, {}, ["a close", "b leave"]);
        await watch.cycle(["a", "b"]);
        await watch.watch.settle();
        watch.take();
        const first = watch.watch.close();
        const again = watch.watch.close();
        const results = await Promise.allSettled([first, again]);
        for (const result of results) {
          assert.equal(result.status, "rejected");
          assert.ok(result.reason instanceof AggregateError);
          assert.equal(result.reason.errors.length, 2);
        }
        assert.equal(first, again);
        assert.deepEqual(watch.take(), [
          "a close",
          "a leave",
          "b close",
          "b leave",
        ]);
      },
    ],
    [
      "a project nobody reaches any more",
      async () => {
        const watch = open(root, "resident", {}, {}, ["a close", "a leave"]);
        await watch.cycle(["a"]);
        await watch.watch.settle();
        watch.take();
        await watch.cycle(["b"]);
        await watch.watch.settle();
        assert.deepEqual(watch.take().slice(-6), [
          "a close",
          "error a: refused",
          "a leave",
          "error a: refused",
          'b refresh [true,["index.ts"],7]',
          "b follow 0",
        ]);
      },
    ],
    [
      "a project an interrupted cycle did not reach",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a"]);
        await watch.watch.settle();
        watch.take();
        await watch.watch.settle(false);
        assert.deepEqual(watch.take(), []);
      },
    ],
    [
      "an event after the end",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a"]);
        await watch.watch.settle();
        await watch.watch.close();
        watch.take();
        watch.edit("a");
        watch.hearing("a").onTopologyChange();
        assert.deepEqual(watch.take(), []);
      },
    ],
    [
      "a watch still delivering",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a", "b"]);
        await watch.watch.settle();
        const delivered = watch.hold("b");
        let idle = false;
        const waiting = watch.watch.whenIdle().then(() => (idle = true));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(idle, false);
        delivered();
        await waiting;
      },
    ],
    [
      "questions about the membership, a rewrite and unresolved imports",
      async () => {
        const asks = async (watch: Watch, answers: boolean): Promise<void> => {
          watch.take();
          const answer = answers ? "moved" : "unknown";
          assert.equal(
            await watch.hearing("a").onMembershipCandidates!(["new.ts"]),
            answer,
          );
          assert.equal(
            await watch.hearing("a").onRepeatedRewrite!("index.ts"),
            answer,
          );
          assert.deepEqual(
            await watch.hearing("a").onUnresolvedLookups!(),
            answers ? { files: [], lines: [] } : undefined,
          );
          assert.deepEqual(
            watch.take(),
            answers
              ? ['a membership ["new.ts"]', "a judges index.ts", "a lookups"]
              : [],
          );
        };
        for (const lane of ["resident", "one-shot"] as const) {
          const watch = open(root, lane);
          await watch.cycle(["a"]);
          await watch.watch.settle();
          await asks(watch, lane === "resident");
          if (lane === "one-shot") continue;
          // A check that ran once read what the session's hosts never heard of.
          watch.edit("a");
          watch.watch.checks()(watch.config("consumer"), [watch.config("a")]);
          await asks(watch, false);
          watch.edit("a");
          await watch.cycle(["a"]);
          await asks(watch, true);
        }
      },
    ],
    [
      "a watch thread that died",
      async () => {
        const watch = open(root, "resident");
        await watch.cycle(["a"]);
        watch.take();
        watch.hearing("a").onFailure(new Error("lost"));
        assert.deepEqual(watch.take(), ["failure lost"]);
      },
    ],
  ];
}

type Watch = ReturnType<typeof open>;

/** Create one watch whose parts write one transcript. */
function open(
  root: string,
  lane: Lane,
  reports: Record<string, Report[]> = {},
  options: ConstructorParameters<typeof WorkspaceProjectWatch>[0] = {},
  refused: string[] = [],
) {
  const log: string[] = [];
  const refusals = new Set(refused);
  const refuse = (name: string): void => {
    if (refusals.delete(name)) throw new Error("refused");
  };
  const config = (name: string) => path.join(root, name, "tsconfig.json");
  const nameOf = (file: string) => path.basename(path.dirname(file));
  const message = (error: unknown) => (error as Error).message;

  // The checks.
  const asked: RunBuildOptions[] = [];
  const begin = (given: RunBuildOptions, change?: ResidentCheckWatchChange) => {
    const name = nameOf(given.tsconfig!);
    asked.push(given);
    log.push(
      `${name} check${change === undefined ? "" : ` ${JSON.stringify(change)}`}`,
    );
    const report = reports[name]?.shift() ?? {};
    if (report.throws === true) throw new Error("refused");
    if (report.delegates !== undefined)
      given.checkWorkspaceProjects!(
        given.tsconfig!,
        report.delegates.map(config),
      );
    for (const files of report.workspace ?? [])
      given.onWorkspaceInputs?.(
        Object.fromEntries(files.map((file) => [file, "digest"])),
      );
    return report;
  };
  const publications = (given: RunBuildOptions, report: Report) => [
    () =>
      report.descriptors === undefined
        ? undefined
        : given.onDescriptorInputs?.(report.descriptors, 5),
    () =>
      report.plugins === undefined
        ? undefined
        : given.onWatchInputs?.(
            report.plugins,
            undefined,
            report.pluginWorkspace,
            report.repaired,
          ),
    () =>
      report.laterRoots === undefined
        ? undefined
        : given.onWatchInputs?.(report.laterRoots),
    () =>
      report.inputs === undefined
        ? undefined
        : given.onProjectInputs?.({ files: report.inputs, globs: [], root }),
  ];
  const end = ({
    delegates: _delegates,
    descriptors: _descriptors,
    inputs: _inputs,
    plugins: _plugins,
    laterRoots: _laterRoots,
    pluginWorkspace: _pluginWorkspace,
    repaired: _repaired,
    throws: _throws,
    workspace: _workspace,
    ...result
  }: Report): TtscBuildResult => ({
    diagnostics: [],
    programFiles: ["index.ts"],
    status: 0,
    stderr: "",
    stdout: "",
    ...result,
  });
  const check = (given: RunBuildOptions): TtscBuildResult => {
    const report = begin(given);
    for (const publish of publications(given, report)) void publish();
    return end(report);
  };

  // The watches.
  const opened: WatchTopologyWorkerProtocol.Options[] = [];
  const workspaces: unknown[][] = [];
  const hearings = new Map<string, WatchTopologyWorkerProtocol.Callbacks>();
  const held = new Map<string, Promise<void>>();
  /** Whether the comparison of a project's watch reaches every input. */
  const compares = new Map<string, boolean>();
  const createTopology: WorkspaceProjectWatch.Operations["createTopology"] = (
    given,
    callbacks,
  ) => {
    const name = nameOf(given.tsconfig!);
    opened.push(given);
    hearings.set(name, callbacks);
    return {
      beginBuild: () => {
        log.push(`${name} begin`);
        return 7;
      },
      close: () => {
        log.push(`${name} close`);
        refuse(`${name} close`);
        return held.get(name) ?? Promise.resolve();
      },
      endBuild: () => void log.push(`${name} end`),
      followUnresolvedImports: async (diagnostics) => {
        log.push(`${name} follow ${diagnostics.length}`);
        refuse(`${name} follow`);
      },
      membershipRevision: 7,
      refresh: async (...args) => {
        const given = [...args];
        while (given.at(-1) === undefined) given.pop();
        log.push(`${name} refresh ${JSON.stringify(given)}`);
        refuse(`${name} refresh ${args[0]}`);
      },
      setDescriptorInputs: async (files, since) =>
        void log.push(
          `${name} descriptors since ${since} ${JSON.stringify(files)}`,
        ),
      setExtraInputs: async (inputs, _identities, workspace, repaired) => {
        workspaces.push([workspace, repaired]);
        log.push(`${name} plugins ${JSON.stringify(inputs)}`);
      },
      setProjectInputs: async ({ files }) =>
        void log.push(`${name} inputs ${JSON.stringify(files)}`),
      flushNotifications: async () => {
        const reached = compares.get(name);
        if (reached !== undefined && callbacks.mayMissChanges!())
          callbacks.onCompared!(reached);
      },
      whenIdle: async () => {
        await held.get(name);
        refuse(`${name} idle`);
      },
    };
  };

  const watch = new WorkspaceProjectWatch(
    options,
    {
      onChange: () => void log.push("change"),
      onError: (location, error) =>
        void log.push(`error ${nameOf(location)}: ${message(error)}`),
      onFailure: (error) => void log.push(`failure ${message(error)}`),
      onProjectInputWatchUnavailable: (roots) =>
        void log.push(`unavailable ${JSON.stringify(roots)}`),
    },
    {
      check,
      checkAsync: async (given) => check(given),
      createTopology,
      ...(lane === "resident"
        ? {
            createSession: () => {
              let name = "";
              return {
                close: async () => {
                  log.push(`${name} leave`);
                  refuse(`${name} leave`);
                },
                judgeRewrite: async (file: string) => {
                  log.push(`${name} judges ${file}`);
                  return "moved" as const;
                },
                membership: async (paths: readonly string[]) => {
                  log.push(`${name} membership ${JSON.stringify(paths)}`);
                  return "moved" as const;
                },
                unresolvedLookups: async () => {
                  log.push(`${name} lookups`);
                  return { files: [], lines: [] };
                },
                run: async (given: RunBuildOptions, change = {}) => {
                  name = nameOf(given.tsconfig!);
                  const report = begin(given, change);
                  for (const publish of publications(given, report))
                    await publish();
                  return end(report);
                },
              };
            },
          }
        : {}),
    },
  );
  return {
    asked,
    compares,
    config,
    /** Run one cycle that reaches these projects. */
    cycle: async (names: string[]): Promise<TtscBuildResult> =>
      lane === "resident"
        ? watch.checksAsync()(config("consumer"), names.map(config))
        : watch.checks()(config("consumer"), names.map(config)),
    /** Announce an edit of a project's one source. */
    edit: (name: string) =>
      hearings.get(name)!.onInputChange({ kind: "compiler", path: "index.ts" }),
    hearing: (name: string) => hearings.get(name)!,
    /** Keep a project's watch delivering until the answer is called. */
    hold: (name: string): (() => void) => {
      let release!: () => void;
      held.set(name, new Promise((resolve) => (release = resolve)));
      return release;
    },
    opened,
    workspaces,
    take: () => log.splice(0),
    watch,
  };
}
