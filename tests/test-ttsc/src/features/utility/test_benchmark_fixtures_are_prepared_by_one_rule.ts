import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphFixture } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphFixture.ts";
import type { TtscBenchmarkGraphStep } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphStep.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies how a checkout becomes a graph benchmark fixture (#3918).
 *
 * The runner and the index benchmark measure the same checkouts. One that is
 * prepared in another way gives numbers of another program.
 *
 * 1. Prepare a missing checkout, an existing one, one without an install, and
 *    one whose directory of a tool shall stay (#3919).
 * 2. Choose the install of every lockfile on both kinds of system.
 * 3. Hide a directory of a tool from git, twice.
 * 4. Remove a directory inside a checkout, and name three that lie outside.
 *
 * @evidence contracts/testing.md#behavioral-verification Both programs prepare their fixtures through these functions, and both agents take their install from the same plan.
 * @evidence contracts/testing.md#independent-expectations The commands are spelled out from the manuals of git and of the package managers. A frozen install must leave the lockfile alone.
 * @evidence contracts/testing.md#distinguishing-cases The clone alone creates the lockfile, so an install planned before it is lost. The exclude file ends without a line break, and the path outside shares its prefix with the checkout.
 * @evidence contracts/testing.md#execution-ownership The case records the commands and starts none. It owns every folder that it changes.
 */
export function test_benchmark_fixtures_are_prepared_by_one_rule(): void {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("graph-fixture-");
  const project = {
    repoName: "vue",
    sourceRepo: "https://example.com/vue.git",
    sourceBranch: "graph",
    tsconfig: "tsconfig.json",
  } as const;
  const install = ["install", "--frozen-lockfile", "--ignore-scripts"];
  const prepare = (
    directory: string,
    install: boolean,
    onRun: () => void = () => {},
    spare?: string[],
  ) => {
    const steps: unknown[] = [];
    TtscBenchmarkGraphFixture.prepare({
      name: "vue",
      project,
      directory,
      logDirectory: root,
      install,
      spare,
      step: {
        say: (text) => void steps.push(text),
        run: (command, args, options: TtscBenchmarkGraphStep.IOptions) => {
          steps.push([[command, ...args].join(" "), options]);
          onRun();
        },
      },
    });
    return steps;
  };
  const options = (label: string, log: string, cwd?: string) => ({
    label,
    logBase: path.join(root, `setup-vue-${log}`),
    ...(cwd === undefined ? {} : { cwd }),
  });
  // Windows takes the program and its arguments as one quoted text (#4029).
  const windows = (command: readonly string[]) => ({
    command: "cmd.exe",
    args: [
      "/d",
      "/v:off",
      "/s",
      "/c",
      `"${[command[0], ...command.slice(1).map((argument) => `^"${argument}^"`)].join(" ")}"`,
    ],
    windowsVerbatimArguments: true,
  });
  const installed = (directory: string) => {
    const step = options(
      "install graph fixture vue (pnpm)",
      "install",
      directory,
    );
    if (process.platform !== "win32")
      return [["pnpm", ...install].join(" "), step];
    const { command, args, ...verbatim } = windows(["pnpm", ...install]);
    return [[command, ...args].join(" "), { ...verbatim, ...step }];
  };
  const refreshed = (directory: string, spared: string = "") => [
    "reusing fixture vue",
    [
      "git fetch --depth=1 origin graph",
      options("refresh graph fixture vue", "fetch", directory),
    ],
    [
      "git reset --hard FETCH_HEAD",
      options("reset graph fixture vue", "reset", directory),
    ],
    [
      `git clean -fdx -e node_modules -e **/node_modules${spared}`,
      options("clean graph fixture vue", "clean", directory),
    ],
  ];

  failures.row("a missing checkout", () => {
    const directory = path.join(root, "work", "vue@graph");
    const steps = prepare(directory, true, () => {
      fs.mkdirSync(path.join(directory, ".git"), { recursive: true });
      fs.writeFileSync(path.join(directory, "pnpm-lock.yaml"), "");
    });
    assert.deepEqual(steps, [
      [
        `git clone --depth 1 --branch graph ${project.sourceRepo} ${directory}`,
        options("clone graph fixture vue", "source"),
      ],
      installed(directory),
    ]);
    assert.deepEqual(prepare(directory, true), [
      ...refreshed(directory),
      installed(directory),
    ]);
    assert.deepEqual(prepare(directory, false), refreshed(directory));
    assert.deepEqual(
      prepare(directory, false, undefined, [".serena"]),
      refreshed(directory, " -e .serena"),
    );
  });
  failures.row("a folder that is no checkout", () => {
    const directory = path.join(root, "plain");
    fs.mkdirSync(directory);
    assert.throws(() => prepare(directory, true), {
      message: `${directory} exists but is not a git checkout`,
    });
  });

  for (const [files, label, command] of [
    [
      ["pnpm-lock.yaml", "package.json"],
      "pnpm",
      ["pnpm", ...install],
    ],
    [
      ["package-lock.json", "package.json"],
      "npm",
      ["npm", "ci", "--ignore-scripts"],
    ],
    [["yarn.lock", "package.json"], "yarn", ["yarn", ...install]],
    [["package.json"], "npm", ["npm", "install", "--ignore-scripts"]],
  ] as const)
    failures.row(`the install of ${files[0]}`, () => {
      const directory = path.join(root, files[0]);
      fs.mkdirSync(directory);
      for (const file of files) fs.writeFileSync(path.join(directory, file), "");
      const plan = (platform: NodeJS.Platform) =>
        TtscBenchmarkGraphFixture.installPlan(directory, { env: {}, platform });
      assert.deepEqual(plan("linux"), {
        label,
        command: command[0],
        args: command.slice(1),
      });
      assert.deepEqual(plan("win32"), {
        label,
        ...windows([...(label === "yarn" ? ["corepack"] : []), ...command]),
      });
    });
  failures.row("the install of a folder without a manifest", () =>
    assert.equal(TtscBenchmarkGraphFixture.installPlan(root), null),
  );

  failures.row("the directory of a tool in git", () => {
    const directory = path.join(root, "ignored");
    const exclude = path.join(directory, ".git", "info", "exclude");
    const ignore = () =>
      TtscBenchmarkGraphFixture.ignore(directory, ".serena/");
    fs.mkdirSync(directory);
    ignore();
    assert.deepEqual(fs.readdirSync(directory), []);

    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.writeFileSync(exclude, "# local\nx.serena/");
    ignore();
    ignore();
    assert.equal(
      fs.readFileSync(exclude, "utf8"),
      "# local\nx.serena/\n# generated by graph benchmark\n.serena/\n",
    );
  });
  failures.row("the removal of a directory", () => {
    const { removeInside } = TtscBenchmarkGraphFixture;
    const directory = path.join(root, "removal");
    const beside = path.join(root, "removal-beside");
    for (const parent of [directory, beside])
      fs.mkdirSync(path.join(parent, ".serena", "cache"), { recursive: true });
    removeInside(directory, ".serena");
    removeInside(directory, ".serena");
    assert.deepEqual(fs.readdirSync(directory), []);
    for (const target of [".", "..", beside])
      assert.throws(() => removeInside(directory, target), {
        message: `refusing to remove path outside ${directory}: ${target}`,
      });
    assert.deepEqual(fs.readdirSync(beside), [".serena"]);
  });
  failures.throwIfFailed("the fixtures are prepared in another way");
}
