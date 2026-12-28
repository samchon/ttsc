import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { runWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/runWatch";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredOwnerThread } from "../../internal/AuthoredOwnerThread";

type Edges = NonNullable<Parameters<typeof runWatch>[3]>;
type Hearing = Parameters<Edges["topology"]>[1];
type Delegation = Parameters<Edges["workspace"]>[1];
type Request = Pick<
  RunBuildOptions,
  "onDescriptorInputs" | "onProjectInputs" | "onWatchInputs"
>;
type Build = (
  request: Request,
) => Partial<TtscBuildResult> | Promise<Partial<TtscBuildResult>>;
type Watch = ReturnType<typeof open>;

/**
 * Verifies what the watch hands from one of its parts to another, and what it
 * does when a part refuses.
 *
 * The topology, the session, the workspace watch, the process pool's process
 * and the parent are supplied here, so each call and each refusal is visible.
 * The neighbour `test_watch_loop_builds_each_change_once` runs the real
 * topology and decides which changes start a build.
 *
 * Every row has a watch of its own, and all rows run even if one fails.
 *
 * 1. One transcript per kind of cycle holds the calls, their arguments and the
 *    printed lines in order, from the owner thread that opens before the inputs
 *    are registered to its end when no host took it.
 * 2. A build's request carries the publications, the delegated checks and the
 *    memory of its Program; their arguments and promises pass unchanged. The
 *    topology hears which build may only repeat the last result. What a change
 *    waited before it was heard counts toward the 60 ms of its batch. The
 *    worker finishes delivering that batch before the build starts. A burst of
 *    writes that outlasts the wait takes one build, and a tool that never
 *    pauses is built after 1000 ms (#3443, #4054).
 * 3. A part that may have missed a change is reported. No later batch claims to be
 *    complete. Load the whole Program after a source loss and reselect the
 *    execution after a plugin loss. Only a batch whose delivery compared every
 *    input stays an ordinary one (samchon/ttsc#3905).
 * 4. Each failure ends the watch with its message, and keeps the status of a build
 *    that had failed already. Shutdown closes the shared process after
 *    everything that leases it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runWatch runs; the calls it makes on its parts, what it prints, its replies and its exit code are compared.
 * @evidence contracts/testing.md#independent-expectations Transcripts, messages and statuses are authored literals, and each argument is compared with the object the row handed in.
 * @evidence contracts/testing.md#distinguishing-cases One edit, a short burst, one that outlasts 500 ms and an endless writer differ in when the build starts. Root and delegated edits during a build distinguish a quiet last interval from one with a change. Moving a write from 440 to 459 ms lets the same build take the edit at 465 ms. Delivery, refusal and shutdown lead to different build counts and statuses. Coverage loss and complete batches, and file and project watches are checked separately.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary project and supplies every part, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_answers_for_every_part_it_joins(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-parts-"),
  );
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "main.ts"), "export {};\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
  );

  const ledger = new TestFailureLedger();
  for (const [name, row] of [
    ...cycles(root),
    ...requests(root),
    ...certainty(root),
    [
      "lost plugin coverage at the root",
      async () => {
        const watch = open(root, {});
        try {
          await watch.settle();
          watch.edit();
          watch.hearing.onError(root, new Error("lost plugin"), true);
          assert.equal(await watch.settle(), 2);
          watch.hearing.onError(root, new Error("lost source"));
          watch.delegation.onChange();
          assert.equal(await watch.settle(), 3);
          assert.deepEqual(watch.builds.slice(1), [
            { reload: true },
            { reload: true },
          ]);
        } finally {
          await watch.stop();
        }
      },
    ] satisfies Rows[number],
    [
      "a comparison in place of lost coverage",
      async () => {
        const answers = [true, false];
        const watch: Watch = open(root, {
          flush: async () => {
            if (watch.hearing.mayMissChanges!())
              watch.hearing.onCompared!(answers.shift()!);
          },
        });
        try {
          await watch.settle();
          watch.edit();
          await watch.settle();
          assert.equal(answers.length, 2, "asked while every watch stands");
          watch.hearing.onError(root, new Error("lost plugin"), true);
          for (let builds = 3; builds <= 4; ++builds) {
            watch.edit();
            assert.equal(await watch.settle(), builds);
          }
          assert.deepEqual(watch.builds.slice(2), [
            { changed: [watch.main], complete: true },
            { reload: true },
          ]);
        } finally {
          await watch.stop();
        }
      },
    ] satisfies Rows[number],
    ...delivery(root),
    ...bursts(root),
    ...queuedBursts(root),
    ...ends(root),
  ])
    await ledger.rowAsync(name, row);
  ledger.throwIfFailed("the watch handed a part something else");
}

type Rows = [name: string, row: () => Promise<void>][];

/** End the timer between two notifications from one worker batch (#3261). */
function delivery(root: string): Rows {
  return (["deliver", "refuse", "close"] as const).map((outcome) => [
    `worker delivery before a build: ${outcome}`,
    async () => {
      const expired = Promise.withResolvers<void>();
      const sent = Promise.withResolvers<void>();
      const watch = open(root, {
        expired: expired.resolve,
        flush: () => sent.promise,
      });
      try {
        assert.equal(await watch.settle(), 1);
        watch.edit();
        await expired.promise;
        assert.equal(
          watch.builds.length,
          1,
          "started before the worker delivered the batch",
        );
        const peer = path.join(root, "src", "peer.ts");
        watch.hearing.onInputChange({ kind: "compiler", path: peer });
        if (outcome === "close") watch.signal("SIGINT");
        if (outcome === "refuse") sent.reject(new Error("delivery failed"));
        else sent.resolve();
        if (outcome === "deliver") {
          assert.equal(await watch.settle(), 2);
          assert.deepEqual(watch.builds[1], {
            changed: [watch.main, peer],
            complete: true,
          });
          // What the delivery brought asks for one more step.
          assert.deepEqual(watch.waits, [40, 20, 20]);
        } else {
          await watch.ended;
          assert.equal(watch.builds.length, 1);
          assert.equal(watch.host.exitCode, outcome === "close" ? 0 : 2);
        }
        assert.deepEqual(
          watch.errors,
          outcome === "refuse" ? ["delivery failed\n"] : [],
        );
      } finally {
        sent.resolve();
        await watch.stop();
      }
    },
  ]);
}

/**
 * Files written while a batch waits and while a build runs. The clock of a row
 * moves by what the watch asked to wait and by the 400 ms of a build.
 */
function bursts(root: string): Rows {
  const run = async (writes: number[]) => {
    let clock = 0;
    let opened = false;
    const starts: number[] = [];
    const pass = (milliseconds: number): void => {
      const end = clock + milliseconds;
      while (writes.length !== 0 && writes[0]! <= end) {
        clock = writes.shift()!;
        watch.edit();
      }
      clock = end;
    };
    const watch: Watch = open(root, {
      build: () => {
        if (opened) {
          starts.push(clock);
          pass(400);
        }
        return {};
      },
      once: false,
      now: () => clock,
      passes: pass,
    });
    try {
      await watch.settle();
      opened = true;
      pass(0);
      await watch.settle();
      return { starts, waits: watch.waits };
    } finally {
      await watch.stop();
    }
  };
  const every = (step: number, last: number) =>
    Array.from({ length: last / step + 1 }, (_, index) => index * step);
  return [
    [
      "one edit",
      async () =>
        assert.deepEqual(await run([0]), { starts: [60], waits: [40, 20] }),
    ],
    [
      "edits that end before the last step",
      async () =>
        assert.deepEqual(await run([0, 20, 40]), {
          starts: [60],
          waits: [40, 20],
        }),
    ],
    ...(
      [
        [120, 140, 5],
        [620, 640, 30],
      ] as const
    ).map(([last, start, steps]): Rows[number] => [
      `a burst of writes for ${last} ms`,
      async () => {
        const { starts, waits } = await run(every(10, last));
        assert.equal(
          starts.length,
          1,
          `a burst of ${last} ms took ${starts.length} builds`,
        );
        // The step after the last write is the first that brings nothing.
        assert.deepEqual(starts, [start]);
        assert.deepEqual(waits, [40, ...new Array<number>(steps).fill(20)]);
      },
    ]),
    [
      "a burst that continues after a running build",
      async () => {
        // The first build ends at 460 ms. Only the second schedule has
        // a quiet interval before that, so its last edit needs a new build.
        const busy = await run([0, 400, 459, 465]);
        const quiet = await run([0, 400, 440, 465]);
        assert.deepEqual(busy.starts, [60, 500]);
        assert.deepEqual(quiet.starts, [60, 460, 860]);
      },
    ],
    [
      "a tool that never pauses",
      async () => {
        const { starts } = await run(every(10, 1200));
        assert.equal(
          starts[0],
          1000,
          `a tool that never pauses was built after ${starts[0]} ms`,
        );
        assert.deepEqual(starts, [1000, 1400]);
      },
    ],
  ];
}

/** Edits in the last interval of a running build count too (#3443). */
function queuedBursts(root: string): Rows {
  const cases = [
    { last: 40, end: 50, waits: [10] },
    { last: 41, end: 50, waits: [10, 20] },
    { last: 40, end: 60, waits: [0] },
    { last: 59, end: 60, waits: [0, 20] },
    { last: 79, end: 80, waits: [0, 20], waited: 60 },
    { last: 999, end: 1000, waits: [0] },
  ];
  return cases.map(({ last, end, waits, waited }) => [
    `second edit at ${last} ms before the build ends at ${end} ms`,
    async () => {
      let time = waited ?? 0;
      const watch: Watch = open(root, {
        now: () => time,
        waited,
        passes: (milliseconds) => {
          time += milliseconds;
        },
        build: () => {
          watch.edit();
          time = last;
          watch.delegation.onChange();
          time = end;
          return {};
        },
      });
      try {
        assert.equal(await watch.settle(), 2);
        assert.deepEqual(watch.waits, waits);
        assert.equal(watch.measured.length, 1);
      } finally {
        await watch.stop();
      }
    },
  ]);
}

/** 1. */
function cycles(root: string): Rows {
  // The thread of the first host opens beside the registration. No host of this
  // watch takes it, so it ends with the first cycle.
  const beginning = [
    "owner opens",
    'refresh [false,null,null,"reportFollows"]',
    "[ttsc] watching .",
    "begin",
    "[ttsc] rebuilding",
    "build {}",
  ];
  return (
    [
      [
        "a build that ends",
        () => ({}),
        [
          "end",
          'refresh [true,["main.ts"],7]',
          "follow 0",
          "settle true",
          "[ttsc] watch build complete",
        ],
      ],
      [
        "a build that fails",
        () => ({
          diagnostics: [
            { category: "error", code: 2307, file: null, messageText: "none" },
          ],
          status: 1,
        }),
        [
          "end",
          'refresh [true,["main.ts"],7]',
          "follow 1",
          "settle true",
          "[ttsc] watch build failed",
        ],
      ],
      [
        "a build without a list of its files",
        () => ({ programFiles: undefined }),
        [
          "end",
          "refresh [true,null,7]",
          "follow 0",
          "settle true",
          "[ttsc] watch build complete",
        ],
      ],
      [
        // Its registration waits for the report that never came.
        "a first build that throws",
        () => {
          throw new Error("no plugin");
        },
        [
          "no plugin",
          "end",
          'refresh [true,null,7,"reportFailed"]',
          "settle false",
          "[ttsc] watch build failed",
        ],
      ],
    ] as [string, Build, string[]][]
  )
    .map(([name, build, rest]): Rows[number] => [
      name,
      async () => {
        const watch = open(root, { build });
        await watch.settle();
        assert.deepEqual(watch.log, [...beginning, ...rest, "owner ends"]);
        await watch.stop();
      },
    ])
    .concat([
      [
        "a build whose membership moved meanwhile",
        async () => {
          const watch: Watch = open(root, {
            build: () => {
              watch.move();
              return {};
            },
          });
          await watch.settle();
          assert.deepEqual(watch.log.slice(beginning.length), [
            "end",
            "settle true",
            "[ttsc] watch build complete",
            "owner ends",
          ]);
          await watch.stop();
        },
      ],
    ]);
}

/** 2. */
function requests(root: string): Rows {
  const publishes = async (argv: string[]): Promise<void> => {
    const inputs = [
      ["plugin"],
      { name: "identities" },
      { "package.json": "digest" },
      ["anchor"],
    ];
    const snapshot = { files: ["rules.md"], globs: [], root };
    const descriptors: [string[], number] = [["plugin.cjs"], 5];
    const answers: unknown[] = [];
    const watch = open(root, {
      argv,
      build: ({ onDescriptorInputs, onProjectInputs, onWatchInputs }) => {
        const publish = onWatchInputs as unknown as (
          ...given: unknown[]
        ) => unknown;
        answers.push(
          onDescriptorInputs!(...descriptors),
          publish(...inputs),
          onProjectInputs!(snapshot),
        );
        return {};
      },
    });
    await watch.settle();
    assert.deepEqual(watch.published, [descriptors, inputs, [snapshot]]);
    // The build waits for the baseline through this very promise.
    assert.ok(answers.every((answer) => answer === watch.receipt));
    await watch.stop();
  };
  return [
    ["what a project build publishes", () => publishes([])],
    ["what a file build publishes", () => publishes(["src/main.ts"])],
    [
      "what a project build is asked",
      async () => {
        const watch = open(root);
        await watch.settle();
        const [request] = watch.projects;
        assert.equal(request!.reportProgramFiles, true);
        assert.equal(request!.quiet, true);
        assert.equal(request!.checkWorkspaceProjects, watch.checks);
        assert.equal(request!.checkWorkspaceProjectsAsync, watch.checksAsync);
        // An input that had moved before it was watched.
        request!.onStaleWatchInputs!();
        assert.equal(await watch.settle(), 2);
        assert.deepEqual(watch.builds, [{}, {}]);
        await watch.stop();
      },
    ],
    [
      "what every build of one file remembers",
      async () => {
        const watch = open(root, { argv: ["src/main.ts"] });
        await watch.settle();
        watch.edit();
        assert.equal(await watch.settle(), 2);
        const [first, second] = watch.files.map(
          ({ lastProgramFile }) => lastProgramFile,
        );
        assert.ok(first !== undefined && first === second);
        assert.ok(!watch.log.includes("owner opens"), "it starts no host");
        await watch.stop();
      },
    ],
    [
      "who shares the resident processes",
      async () => {
        const watch = open(root);
        await watch.settle();
        assert.equal(watch.pools.length, 2);
        assert.ok(watch.pools.every((pool) => pool === watch.pool));
        await watch.stop();
      },
    ],
    [
      "who answers for the membership, a rewrite and the lookups",
      async () => {
        const project = open(root);
        await project.settle();
        assert.equal(
          await project.hearing.onMembershipCandidates!(["a.ts"]),
          "same",
        );
        assert.equal(await project.hearing.onRepeatedRewrite!("b.ts"), "moved");
        assert.deepEqual(await project.hearing.onUnresolvedLookups!(), {
          files: ["c.ts"],
          lines: [],
        });
        assert.deepEqual(project.asked, [["a.ts"], ["b.ts"], []]);
        await project.stop();
        const file = open(root, { argv: ["src/main.ts"] });
        await file.settle();
        assert.equal(
          await file.hearing.onMembershipCandidates!(["a.ts"]),
          "unknown",
        );
        assert.equal(await file.hearing.onRepeatedRewrite!("b.ts"), "unknown");
        assert.equal(await file.hearing.onUnresolvedLookups!(), undefined);
        await file.stop();
      },
    ],
    [
      "a delegated change still on its way",
      async () => {
        const watch = open(root);
        await watch.settle();
        watch.beforeIdle(() => watch.delegation.onChange());
        assert.equal(await watch.settle(), 2);
        await watch.stop();
      },
    ],
    [
      // Such a cycle need not read the root project (samchon/ttsc#2924).
      "which cycles may repeat the last result",
      async () => {
        const watch = open(root);
        await watch.settle();
        watch.delegation.onChange();
        assert.equal(await watch.settle(), 2);
        watch.delegation.onChange();
        watch.edit();
        assert.equal(await watch.settle(), 3);
        assert.deepEqual(
          watch.log.filter((line) => line.startsWith("begin")),
          ["begin", "begin or repeat", "begin"],
        );
        await watch.stop();
      },
    ],
    [
      // The system held each change back for a while (samchon/ttsc#2934).
      "how long a batch still waits",
      async () => {
        const watch = open(root, { waited: 45 });
        await watch.settle();
        const change = { kind: "compiler", path: watch.main } as const;
        watch.edit();
        // It joins the batch, which counts from its first change. It came in the
        // last step, so another one follows.
        watch.hearing.onInputChange({ invalidate: true, kind: "compiler" });
        assert.equal(await watch.settle(), 2);
        watch.delegation.onChange(change);
        assert.equal(await watch.settle(), 3);
        assert.deepEqual(watch.waits, [15, 20, 15]);
        assert.deepEqual(watch.measured, [change, change]);
        await watch.stop();
      },
    ],
    [
      "how long a change heard during a build still waits",
      async () => {
        const watch: Watch = open(root, {
          build: () => {
            watch.edit();
            return {};
          },
          waited: 100,
        });
        assert.equal(await watch.settle(), 2);
        assert.deepEqual(watch.waits, [0]);
        await watch.stop();
      },
    ],
    [
      "what is told only on request",
      async () => {
        const place = path.join(root, "src");
        const environments: Record<string, string>[] = [
          { TTSC_WATCH_DEBUG_INPUTS: "1" },
          {},
        ];
        for (const env of environments) {
          const watch = open(root, { env });
          await watch.settle();
          watch.hearing.onInputChange({ kind: "compiler", path: place });
          watch.hearing.onInputChange({ invalidate: true, kind: "compiler" });
          await watch.hearing.onMembershipCandidates!([place]);
          let rootReads = 0;
          watch.hearing.onProjectInputWatchRoots?.(
            new Proxy([place], {
              get(target, key, receiver) {
                if (key === "0") ++rootReads;
                return Reflect.get(target, key, receiver);
              },
            }),
          );
          await watch.settle();
          assert.deepEqual(
            watch.log.filter((line) => line.startsWith("[ttsc:debug]")),
            "TTSC_WATCH_DEBUG_INPUTS" in env
              ? [
                  "cycle {}",
                  "change compiler src",
                  "change compiler invalidate (unnamed)",
                  'membership same ["src"]',
                  'roots ["src"]',
                  `cycle ${JSON.stringify({ invalidate: true, changed: [place] })}`,
                ].map((line) => `[ttsc:debug] ${line}`)
              : [],
          );
          // A config change reloads the project without needing the name.
          // Only a debug message should ask for it (#3114).
          let pathReads = 0;
          watch.hearing.onInputChange({
            kind: "config",
            get path() {
              ++pathReads;
              return place;
            },
          });
          await watch.settle();
          await watch.stop();
          if (env.TTSC_WATCH_DEBUG_INPUTS) {
            assert.equal(rootReads, 1);
            assert.ok(watch.log.includes("[ttsc:debug] change config src"));
          } else
            assert.deepEqual(
              [rootReads, pathReads],
              [0, 0],
              "disabled debug read watch paths",
            );
          assert.equal(
            watch.hearing.onProjectInputWatchRoots !== undefined,
            Boolean(env.TTSC_WATCH_DEBUG_INPUTS),
            "watch subscribed to roots without debug",
          );
        }
      },
    ],
  ];
}

/** 3. */
function certainty(root: string): Rows {
  const place = path.join(root, "src");
  const refused = "[ttsc] watch error on .: refused\n";
  const unobserved =
    "[ttsc] project-input watch unavailable on src; changes under this root are found late or with the next build\n";
  const throws: Build = () => {
    throw new Error("no plugin");
  };
  return (
    [
      ["nothing was lost", {}, () => {}, "", true],
      [
        "a report the topology refused",
        { refusals: ["refresh report"] },
        () => {},
        refused,
        false,
      ],
      [
        "imports the topology refused",
        { refusals: ["follow"] },
        () => {},
        refused,
        false,
      ],
      [
        "a listing refused after a build that threw",
        { build: throws, refusals: ["refresh reportFailed"] },
        () => {},
        refused,
        false,
      ],
      [
        "a listing after a build that threw",
        { build: throws },
        () => {},
        "",
        true,
      ],
      [
        "a watcher that ended",
        {},
        ({ hearing }) => hearing.onError(place, new Error("ended")),
        "[ttsc] watch error on src: ended\n",
        false,
      ],
      [
        "an input nobody can watch",
        {},
        ({ hearing }) => hearing.onProjectInputWatchUnavailable!([place]),
        unobserved,
        false,
      ],
      // These concern another project, whose own watch keeps its account.
      [
        "a delegated watcher that ended",
        {},
        ({ delegation }) => delegation.onError(place, new Error("ended")),
        "[ttsc] watch error on src: ended\n",
        true,
      ],
      [
        "a delegated input nobody can watch",
        {},
        ({ delegation }) => delegation.onProjectInputWatchUnavailable!([place]),
        unobserved,
        true,
      ],
    ] as [string, Parts, (watch: Watch) => void, string, boolean][]
  ).map(([name, parts, act, told, complete]) => [
    name,
    async () => {
      const watch = open(root, parts);
      await watch.settle();
      act(watch);
      // The first batch after a throw selects everything again.
      for (const count of [2, 3]) {
        watch.edit();
        assert.equal(await watch.settle(), count);
      }
      assert.equal(watch.errors.join(""), told);
      assert.deepEqual(watch.builds.at(-1), {
        changed: [watch.main],
        ...(complete ? { complete: true } : { invalidate: true }),
      });
      await watch.stop();
    },
  ]);
}

/** 4. */
function ends(root: string): Rows {
  const refused = /^refused\n$/;
  const shutdown = /^ttsc: watch shutdown failed: refused\n$/;
  const interrupt = (watch: Watch): void => watch.signal("SIGINT");
  const ask =
    (type: string) =>
    ({ host }: Watch): void =>
      void host.emit("message", { id: "last", type });
  const ways: [string, string[], (watch: Watch) => void, RegExp][] = [
    [
      "a lost topology",
      [],
      ({ hearing }) => hearing.onFailure(new Error("refused")),
      refused,
    ],
    [
      "a lost delegated watch",
      [],
      ({ delegation }) => delegation.onFailure(new Error("refused")),
      refused,
    ],
    [
      "output nobody can write",
      [],
      ({ host }) => host.stdout.emit("error", new Error("refused")),
      refused,
    ],
    ["an idle query", ["idle"], ask("ttsc.watch.settle"), refused],
    ["a settle reply", ["send"], ask("ttsc.watch.settle"), refused],
    ["a stop reply", ["send"], ask("ttsc.watch.stop"), refused],
    ["the parent's channel", ["disconnect"], interrupt, refused],
    ["the topology's end", ["topology closed"], interrupt, shutdown],
    ["the session's end", ["session closed"], interrupt, shutdown],
    ["the workspace's end", ["workspace closed"], interrupt, shutdown],
    ["the process's end", ["process closed"], interrupt, /pool shutdown/],
  ];
  return [
    ...ways.flatMap(([name, refusals, act, told]) =>
      [0, 3].map((status): Rows[number] => [
        `${name} after a build that ended with ${status}`,
        async () => {
          const watch = open(root, { build: () => ({ status }) });
          assert.equal(await watch.settle(), 1);
          watch.refuse(refusals);
          act(watch);
          await watch.ended;
          assert.equal(watch.host.exitCode, status === 0 ? 2 : status);
          assert.match(watch.errors.join(""), told);
          assert.deepEqual(watch.closed(), CLOSED);
        },
      ]),
    ),
    ...[0, 3].map((status): Rows[number] => [
      `a delegated step that rejects after a build that ended with ${status}`,
      async () => {
        const watch = open(root, {
          build: () => ({ status }),
          refusals: ["settle"],
        });
        await watch.ended;
        assert.equal(watch.host.exitCode, status === 0 ? 2 : status);
        assert.match(watch.errors.join(""), /^refused\n/);
        assert.deepEqual(watch.closed(), CLOSED);
      },
    ]),
    [
      "a build that throws after one that ended with 3",
      async () => {
        let status = 3;
        const watch = open(root, {
          build: () => {
            if (status === 0) throw new Error("no plugin");
            const answer = { status };
            status = 0;
            return answer;
          },
          once: false,
        });
        await watch.settle();
        watch.edit();
        assert.equal(await watch.settle(), 2);
        await watch.stop();
        assert.equal(watch.host.exitCode, 3);
      },
    ],
    [
      "a first registration that is refused",
      async () => {
        const watch = open(root, { refusals: ["refresh reportFollows"] });
        await watch.ended;
        assert.deepEqual(
          [watch.returned, watch.host.exitCode, watch.builds.length],
          [0, 2, 0],
        );
        assert.equal(watch.errors.join(""), "refused\n");
        assert.deepEqual(watch.closed(), CLOSED);
        assert.deepEqual(watch.held(), []);
        assert.ok(watch.log.includes("owner ends"), "without any cycle");
      },
    ],
    [
      "a signal nobody can hold",
      async () => {
        const watch = open(root, { refusals: ["SIGTERM"] });
        await watch.ended;
        assert.deepEqual([watch.returned, watch.host.exitCode], [2, 2]);
        assert.equal(watch.errors.join(""), "refused\n");
        assert.deepEqual(watch.closed(), CLOSED);
        assert.deepEqual([watch.held(), watch.builds], [[], []]);
      },
    ],
    ...(
      [
        [255, 255],
        [256, 1],
        [-1, 1],
        [1.5, 1],
      ] as const
    ).map(([status, code]): Rows[number] => [
      `a build that ended with ${status}`,
      async () => {
        const watch = open(root, { build: () => ({ status }) });
        await watch.settle();
        await watch.stop();
        assert.equal(watch.host.exitCode, code);
      },
    ]),
    [
      "a parent without a channel",
      async () => {
        const watch = open(root, { connected: false });
        assert.deepEqual(
          ["message", "disconnect"].map((name) =>
            watch.host.listenerCount(name),
          ),
          [0, 0],
        );
        await watch.stop();
        assert.deepEqual(
          [watch.host.exitCode, watch.sent, watch.disconnects(), watch.errors],
          [0, [], 0, []],
        );
      },
    ],
    [
      "the order of the shutdown",
      async () => {
        const watch = open(root);
        await watch.settle();
        await watch.stop();
        assert.deepEqual(watch.closed(), CLOSED);
        assert.equal(watch.log.at(-1), "process closed");
      },
    ],
  ];
}

const CLOSED = [
  "process closed",
  "session closed",
  "topology closed",
  "workspace closed",
];

interface Parts {
  argv?: string[];
  build?: Build;
  connected?: boolean;
  env?: Record<string, string>;
  expired?: () => void;
  flush?: () => Promise<void>;
  now?: () => number;
  /** Whether only the first build is the authored one. */
  once?: boolean;
  /** Hears how long each timer of a batch waited, before the timer acts. */
  passes?: (milliseconds: number) => void;
  /** Calls that fail once with "refused". */
  refusals?: string[];
  /** How long every change waited before it was heard, in milliseconds. */
  waited?: number;
}

const turn = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

/** Start one watch whose every part is the test's. */
function open(root: string, parts: Parts = {}) {
  const main = path.join(root, "src", "main.ts");
  const log: string[] = [];
  const errors: string[] = [];
  const refusals = new Set(parts.refusals);
  /** Whether this call is one to refuse. */
  const refuses = (name: string): boolean => refusals.delete(name);
  const answer = async (name: string, shown?: string): Promise<void> => {
    if (shown !== undefined) log.push(shown);
    await turn();
    if (refuses(name)) throw new Error("refused");
  };
  const close = async (name: string, turns: number): Promise<void> => {
    for (let count = 0; count < turns; ++count) await turn();
    log.push(name);
    if (refuses(name)) throw new Error("refused");
  };

  // The parent and the signals.
  let disconnects = 0;
  let left = parts.connected === false;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => (end = resolve));
  const signals = new Map<string, () => void>();
  const leave = (): void => {
    if (left && signals.size === 0) setImmediate(end);
  };
  const sent: unknown[] = [];
  const replies = new EventEmitter();
  const stream = (write: (text: string) => void) =>
    Object.assign(new EventEmitter(), { write });
  const host = Object.assign(new EventEmitter(), {
    connected: parts.connected !== false,
    disconnect: (): void => {
      ++disconnects;
      left = true;
      host.connected = false;
      leave();
      if (refuses("disconnect")) throw new Error("refused");
    },
    env: parts.env ?? {},
    exitCode: undefined as number | undefined,
    send: (
      message: { builds?: number; id: string },
      done: (error: Error | null) => void,
    ): void => {
      if (refuses("send")) return done(new Error("refused"));
      sent.push(message);
      done(null);
      replies.emit(message.id, message.builds);
    },
    stderr: stream((text) => errors.push(text)),
    stdout: stream((text) =>
      log.push(text.trimEnd().replace(/(rebuilding) at .*/, "$1")),
    ),
  });

  // The builds.
  const builds: ResidentCheckWatchChange[] = [];
  const projects: RunBuildOptions[] = [];
  const files: Parameters<Parameters<typeof runWatch>[2]>[0][] = [];
  let authored = parts.build;
  const build = async (
    request: Request,
    change: ResidentCheckWatchChange,
  ): Promise<TtscBuildResult> => {
    builds.push(change);
    log.push(`build ${JSON.stringify(change)}`);
    const plan = authored;
    if (parts.once !== false) authored = undefined;
    return {
      diagnostics: [],
      programFiles: ["main.ts"],
      status: 0,
      stderr: "",
      stdout: "",
      ...(await plan?.(request)),
    };
  };

  // The topology.
  const published: unknown[][] = [];
  const receipt = Promise.resolve();
  const publish = (...given: unknown[]): Promise<void> => {
    published.push(given);
    return receipt;
  };
  let hearing!: Hearing;
  const topology = {
    beginBuild: (mayRepeat?: boolean): number => {
      log.push(mayRepeat === true ? "begin or repeat" : "begin");
      return topology.membershipRevision;
    },
    close: () => close("topology closed", 1),
    endBuild: () => void log.push("end"),
    flushNotifications: parts.flush ?? (() => Promise.resolve()),
    followUnresolvedImports: (diagnostics: readonly unknown[]) =>
      answer("follow", `follow ${diagnostics.length}`),
    membershipRevision: 7,
    refresh: (...given: unknown[]) =>
      answer(
        `refresh ${String(given[3] ?? "report")}`,
        `refresh ${JSON.stringify(given)}`,
      ),
    setDescriptorInputs: publish,
    setExtraInputs: publish,
    setProjectInputs: publish,
    whenIdle: () => answer("idle"),
  };

  // The delegated projects.
  const checks = () => assert.fail("no delegated check runs here");
  const checksAsync = async () => checks();
  let delegation!: Delegation;
  let beforeIdle: (() => void) | undefined;
  const workspace = {
    checks: () => checks,
    checksAsync: () => checksAsync,
    close: () => close("workspace closed", 3),
    settle: (complete: unknown) =>
      answer("settle", `settle ${String(complete)}`),
    whenIdle: async (): Promise<void> => {
      await turn();
      beforeIdle?.();
      beforeIdle = undefined;
    },
  };

  const asked: (readonly string[])[] = [];
  const pool = new ResidentCheckProcessPool(
    () =>
      ({
        close: () => close("process closed", 0),
      }) as unknown as ResidentCheckProcessPool.Process,
    () => {
      log.push("owner opens");
      const thread = new AuthoredOwnerThread();
      thread.once("exit", () => log.push("owner ends"));
      return thread.worker;
    },
  );
  const pools: unknown[] = [];

  // The wait of a batch.
  const measured: unknown[] = [];
  const waits: number[] = [];
  let timerElapsed = 0;
  const returned = runWatch(
    parseTtscBuildArgs([
      "--cwd",
      root,
      "--watch",
      "--preserveWatchOutput",
      ...(parts.argv ?? []),
    ]),
    false,
    async (request) => {
      files.push(request);
      const result = await build(request, {});
      request.onProgramFiles?.(result.programFiles!, result.diagnostics);
      return result.status;
    },
    {
      // Advance only by the requested delay, regardless of machine load.
      delay: (start, milliseconds) => {
        waits.push(milliseconds);
        return setTimeout(() => {
          parts.passes?.(milliseconds);
          timerElapsed += milliseconds;
          start();
          if (timerElapsed >= 60) parts.expired?.();
        }, 0);
      },
      hold: (signal, listener) => {
        if (refuses(signal)) throw new Error("refused");
        signals.set(signal, listener);
        return () => {
          signals.delete(signal);
          leave();
        };
      },
      host: host as unknown as Edges["host"],
      now: parts.now ?? (() => timerElapsed),
      pool: () => pool,
      session: (given) => {
        pools.push(given);
        given.acquire("host", {} as never, ["project"]);
        return {
          close: () => close("session closed", 2),
          judgeRewrite: async (file) => {
            asked.push([file]);
            return "moved";
          },
          membership: async (paths) => {
            asked.push(paths);
            return "same";
          },
          unresolvedLookups: async () => {
            asked.push([]);
            return { files: ["c.ts"], lines: [] };
          },
          run: async (request, change = {}) => {
            projects.push(request);
            return build(request, change);
          },
        };
      },
      topology: (_, callbacks) => {
        hearing = callbacks;
        return topology as unknown as ReturnType<Edges["topology"]>;
      },
      waited: (change) => {
        measured.push(change);
        return parts.waited ?? 0;
      },
      workspace: (options, callbacks) => {
        pools.push(options.residentCheckProcesses);
        delegation = callbacks;
        return workspace as unknown as ReturnType<Edges["workspace"]>;
      },
    },
  );

  let questions = 0;
  return {
    asked,
    /** Do this before the delegated projects next say they are idle. */
    beforeIdle: (action: () => void) => void (beforeIdle = action),
    builds,
    checks,
    checksAsync,
    /** What was closed, by name. */
    closed: () => log.filter((line) => line.endsWith(" closed")).sort(),
    delegation,
    disconnects: () => disconnects,
    /** Announce an edit of the one source. */
    edit: () => hearing.onInputChange({ kind: "compiler", path: main }),
    ended,
    errors,
    files,
    hearing,
    held: () => [...signals.keys()],
    host,
    log,
    main,
    /** The changes the watch asked the wait of. */
    measured,
    /** Move the membership as a delivered notification does. */
    move: () => void ++topology.membershipRevision,
    pool,
    pools,
    projects,
    published,
    receipt,
    refuse: (names: readonly string[]) =>
      names.forEach((name) => refusals.add(name)),
    returned,
    sent,
    /** Wait until nothing is left to do; answers the builds so far. */
    settle: (): Promise<number> => {
      const id = `settle-${++questions}`;
      const reply = new Promise<number>((resolve) => replies.once(id, resolve));
      host.emit("message", { id, type: "ttsc.watch.settle" });
      return reply;
    },
    signal: (name: string) => signals.get(name)?.(),
    stop: async (): Promise<void> => {
      signals.get("SIGINT")?.();
      await ended;
    },
    /** How long each timer of a batch was asked to wait, in milliseconds. */
    waits,
  };
}
