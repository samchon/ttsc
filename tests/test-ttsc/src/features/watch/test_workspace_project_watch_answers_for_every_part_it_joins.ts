import assert from "node:assert/strict";
import path from "node:path";

import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  type WorkspaceProjectReport,
  openWorkspaceProjects,
} from "../../internal/openWorkspaceProjects";

/**
 * Verifies what the check, the session and the watch of a delegated project are
 * told, in which order, and which second check asks for another cycle.
 *
 * Each row owns one watch whose parts write into one transcript, so a dropped
 * call, a dropped argument, a changed order and an extra check all differ from
 * the authored lines. A reply that a part refuses is the word "refused".
 *
 * 1. Both lanes ask a check and a watch for the same project with every option.
 *    One transcript per lane holds a first cycle, a changed one and a throw.
 * 2. Only inputs that moved are published again, and a check that reported none
 *    keeps those of the last one.
 * 3. A second check that differs in any one part requests a cycle, and one that
 *    differs only in its files refreshes the watch alone.
 * 4. A wait for the events of all projects ends with the last one, and a watch
 *    that ended for good is told to the owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The real WorkspaceProjectWatch runs its hooks, settle and whenIdle; every call it makes on its parts and its owner is compared in order.
 * @evidence contracts/testing.md#independent-expectations Transcripts are authored line by line from the documented order of registration, publication, check and hand-over.
 * @evidence contracts/testing.md#distinguishing-cases Resident and one-shot checks, changed and unchanged inputs, and second checks that differ in one part each stand beside their twin. What a lost part, a moved config or a departed project changes belongs to units of their own.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_workspace_project_watch_answers_for_every_part_it_joins(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-parts-"),
  );
  const ledger = new TestFailureLedger();
  for (const [name, row] of [
    ...questions(root),
    ...cycles(root),
    ...publications(root),
    ...pluginWorkspaces(root),
    ...seconds(root),
    ...verifiedDiagnostics(root),
    ...owner(root),
  ])
    await ledger.rowAsync(name, row);
  ledger.throwIfFailed("a part of a delegated project was told something else");
}

type Rows = [name: string, row: () => Promise<void>][];

/** 1. */
function questions(root: string): Rows {
  const base = { cacheDir: "cache", checkers: 3, singleThreaded: true };
  return (["resident", "one-shot"] as const).map((lane) => [
    `what the ${lane} lane asks`,
    async () => {
      const watch = openWorkspaceProjects(root, lane, {}, base);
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

/** 1. */
function cycles(root: string): Rows {
  const missing: TtscBuildResult["diagnostics"] = [
    { category: "error", code: 2307, file: null, messageText: "none" },
  ];
  return [
    [
      "resident cycles",
      async () => {
        const watch = openWorkspaceProjects(root, "resident", {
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
        const watch = openWorkspaceProjects(root, "one-shot", {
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
        const watch = openWorkspaceProjects(root, "one-shot", {
          a: [{}, { throws: true }],
        });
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

/** 2. */
function publications(root: string): Rows {
  const known: WorkspaceProjectReport = {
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
    ] as [string, WorkspaceProjectReport, string[]][]
  ).map(([name, report, published]) => [
    name,
    async () => {
      const watch = openWorkspaceProjects(root, "one-shot", {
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
  const baseline = (): WorkspaceProjectReport => ({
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
    ] as [string, WorkspaceProjectReport, boolean][]
  ).map(([name, report, publish]) => [
    `plugin workspace ${name}`,
    async () => {
      const watch = openWorkspaceProjects(root, "one-shot", {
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

/** 3. */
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
      [
        "another status and another file",
        { programFiles: ["new.ts"], status: 1 },
        ['a refresh [true,["new.ts"],7]', "change"],
      ],
    ] as [string, WorkspaceProjectReport, string[]][]
  ).map(([name, second, told]) => [
    `a second check with ${name}`,
    async () => {
      const watch = openWorkspaceProjects(root, "one-shot", {
        a: [{}, second],
      });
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
      const watch = openWorkspaceProjects(root, "one-shot", {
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

/** 4. */
function owner(root: string): Rows {
  return [
    [
      "a watch still delivering",
      async () => {
        const watch = openWorkspaceProjects(root, "resident");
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
      "a watch thread that died",
      async () => {
        const watch = openWorkspaceProjects(root, "resident");
        await watch.cycle(["a"]);
        watch.take();
        watch.hearing("a").onFailure(new Error("lost"));
        assert.deepEqual(watch.take(), ["failure lost"]);
      },
    ],
  ];
}
