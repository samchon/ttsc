import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";

import { TestExecutor } from "../../../../utils/src/TestExecutor";
import type { UnitWorkerPool } from "../../../../utils/src/internal/UnitWorkerPool";

/**
 * Verifies the unit runner selects every named file and passes only when each
 * one settled once as the population expects.
 *
 * 1. Select files from nested folders, a single file and two packages, with and
 *    without filters, and compare the exact request to the pool.
 * 2. Let the pool report a failure, an unexpected skip, an expected skip that ran,
 *    a file twice, a file never and a broken worker, on two platforms.
 * 3. Require a failed verdict for an empty selection and a missing folder, and for
 *    a process that ends successfully before the run did.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runner walks real folders; the case plays the pool, which owns processes, and reads the printed verdict and the exit code.
 * @evidence contracts/testing.md#independent-expectations Literal file lists and verdict lists state what is selected and what fails. Node ends with code 0 when nothing is left to do, even in the middle of a run.
 * @evidence contracts/testing.md#distinguishing-cases Files without the prefix or the extension, repeated and combined filters, the same skip on two platforms, zero, one and two settlements, and an exit with and without an error code each differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the folders. Workers belong to test_unit_worker_pool_settles_every_case_once and test_unit_worker_isolates_and_reports_each_file.
 */
export async function test_test_executor_requires_each_named_case(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-unit-discovery-");
  TestProject.writeFiles(root, {
    "one/test_plain.ts": "",
    "one/test_skip.ts": "",
    "one/deep/er/test_deep.ts": "",
    "one/helper.ts": "",
    "one/test_notes.md": "",
    "one/test_folder.ts/test_inside.ts": "",
    "two/test_two.ts": "",
    "none/readme.md": "",
  });
  const one = path.join(root, "one");
  const two = path.join(root, "two");
  const every = ["test_deep", "test_inside", "test_plain", "test_skip"];

  type Outcome = UnitWorkerPool.IResult["status"];
  const run = async (
    props: Parameters<typeof TestExecutor.main>[0],
    options: {
      args?: string[];
      platform?: NodeJS.Platform;
      outcomes?: Record<string, Outcome[]>;
      during?: (pool: UnitWorkerPool.IProps, owner: EventEmitter) => void;
    } = {},
  ) => {
    const requests: UnitWorkerPool.IProps[] = [];
    const warnings: string[] = [];
    let printed = "";
    const owner = Object.assign(new EventEmitter(), {
      argv: ["node", "--include=ignored", ...(options.args ?? [])],
      cwd: () => "current",
      env: { OWN: "1" } as NodeJS.ProcessEnv,
      exitCode: undefined as number | undefined,
      platform: options.platform ?? "linux",
    });
    await TestExecutor.main(
      props,
      { skips: { test_skip: ["linux", "darwin"] } },
      {
        bind: () => "run-root",
        print: (text) => void (printed += text),
        warn: (text) => void warnings.push(text),
        owner,
        run: async (request) => {
          requests.push(request);
          for (const unit of request.cases) {
            const name = path.basename(unit.file, ".ts");
            for (const status of options.outcomes?.[name] ?? [
              name === "test_skip" ? "skipped" : "returned",
            ])
              request.onSettled(
                unit,
                [{ name, status, milliseconds: 1234 }],
                `<${name}>`,
              );
          }
          options.during?.(request, owner);
        },
      },
    );
    assert.equal(requests.length, 1);
    assert.deepEqual(owner.eventNames(), []);
    const verdict = printed.search(/^(?:Success|Failed)$/m);
    assert.notEqual(verdict, -1, printed);
    return {
      request: requests[0]!,
      names: requests[0]!.cases
        .map(({ file }) => path.basename(file, ".ts"))
        .sort(),
      warnings,
      printed,
      exitCode: owner.exitCode,
      failures: [...printed.slice(verdict).matchAll(/^ {2}- (.+)$/gm)].map(
        (match) => match[1]!,
      ),
    };
  };

  const healthy = await run([
    { location: one },
    { location: [path.join(two, "test_two.ts")], directory: two },
  ]);
  assert.equal(healthy.exitCode, undefined, healthy.printed);
  assert.deepEqual(healthy.failures, []);
  assert.deepEqual(healthy.warnings, []);
  assert.match(healthy.printed, /^Success$/m);
  assert.match(healthy.printed, /<test_plain>.*test_plain.*1,234 ms/);
  assert.match(healthy.printed, /test_skip: SKIPPED/);
  assert.match(healthy.printed, /^1 case\(s\) skipped; no coverage claimed/m);
  assert.ok(
    healthy.printed.includes(
      "Case time by suite\n  4,936 ms current, 4 case(s)\n  1,234 ms two, 1 case(s)\nSuccess\n",
    ),
    healthy.printed,
  );
  assert.deepEqual(
    healthy.request.cases
      .map(({ file, directory }) => [path.relative(root, file), directory])
      .sort(([left], [right]) => (left! < right! ? -1 : 1)),
    [
      [path.join("one", "deep", "er", "test_deep.ts"), "current"],
      [path.join("one", "test_folder.ts", "test_inside.ts"), "current"],
      [path.join("one", "test_plain.ts"), "current"],
      [path.join("one", "test_skip.ts"), "current"],
      [path.join("two", "test_two.ts"), two],
    ],
  );
  const { size, root: runRoot, environment } = healthy.request;
  const { grace, limit, notice } = healthy.request;
  assert.ok(size >= 1 && size <= 4, String(size));
  assert.deepEqual([runRoot, environment], ["run-root", { OWN: "1" }]);
  assert.ok(notice > 0 && notice < limit && limit <= 120_000);
  assert.ok(grace > 0 && grace < limit);

  for (const [args, names] of [
    [["--include=plain, deep"], ["test_deep", "test_plain"]],
    [
      ["--include=plain", "--include=skip"],
      ["test_plain", "test_skip"],
    ],
    [["--exclude=plain,deep"], ["test_inside", "test_skip"]],
    [["--include=test_", "--exclude=i"], ["test_deep"]],
    [["--include="], every],
  ] as const) {
    const filtered = await run({ location: one }, { args: [...args] });
    assert.deepEqual(filtered.names, names, args.join(" "));
    assert.equal(filtered.exitCode, undefined, filtered.printed);
  }

  const failed = await run(
    { location: one },
    {
      outcomes: {
        test_deep: ["failed"],
        test_inside: [],
        test_plain: ["skipped"],
        test_skip: ["returned"],
      },
      during: ({ cases, onNotice, onBroken }) => {
        onNotice(cases[0]!, 60_000);
        onBroken("A worker broke", "<broken>");
      },
    },
  );
  assert.equal(failed.exitCode, 1);
  assert.match(failed.printed, /<test_deep>/);
  assert.match(failed.printed, /<broken>/);
  assert.match(failed.printed, /still runs after 60,000 ms/);
  const inside = path.join(one, "test_folder.ts", "test_inside.ts");
  assert.deepEqual(
    failed.failures.toSorted(),
    [
      "A worker broke",
      `test_deep (${path.join(one, "deep", "er", "test_deep.ts")})`,
      "test_plain skipped on linux, where it must run",
      "test_skip ran on linux, where unitPopulation expects it to skip",
      `${inside} settled 0 times`,
    ].toSorted(),
  );

  const windows = await run({ location: one }, { platform: "win32" });
  assert.deepEqual(windows.failures, [
    "test_skip skipped on win32, where it must run",
  ]);
  const twice = await run(
    { location: two },
    { outcomes: { test_two: ["returned", "returned"] } },
  );
  assert.deepEqual(twice.failures, [
    `${path.join(two, "test_two.ts")} settled 2 times`,
  ]);

  const none = path.join(root, "none");
  const missing = path.join(root, "missing");
  for (const [location, args, failures] of [
    [none, [], [`No tests were discovered under ${none}`]],
    [one, ["--include=absent"], ["No tests matched --include=absent"]],
    [[missing, two], [], [`Test discovery failed under ${missing}`]],
  ] as const) {
    const empty = await run(
      { location: [location].flat() as string[] },
      { args: [...args] },
    );
    assert.deepEqual(empty.failures, failures);
    assert.equal(empty.exitCode, 1);
  }

  for (const [code, warned] of [
    [0, 1],
    [2, 0],
  ] as const) {
    let during: number | undefined;
    const ended = await run(
      { location: two },
      {
        during: (_pool, owner) => {
          owner.emit("exit", code);
          during = (owner as EventEmitter & { exitCode?: number }).exitCode;
        },
      },
    );
    assert.equal(ended.warnings.length, warned);
    assert.equal(during, warned ? 1 : undefined);
  }
}
