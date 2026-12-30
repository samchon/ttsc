import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { ProjectRootFiles } from "../../../../../packages/ttsc/src/compiler/internal/project/ProjectRootFiles";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies the root list of a referenced project is asked of the compiler once
 * per state of its inputs, whichever run asks.
 *
 * Every ttsx run of a solution started `tsc --showConfig` once per referenced
 * config although nothing had changed (samchon/ttsc#2455). A stored list that
 * misses one input selects the wrong project for a file, so each input moves
 * here alone.
 *
 * 1. Ask twice from one state: only the first question starts the compiler.
 * 2. Move each input of the list and one file that is none of them, and return to
 *    an earlier state.
 * 3. Reject partial lists, failures and edits during listing. Check reuse across
 *    changes to a package lookup and with unknown inputs.
 * 4. Prepare a solution three times through the launcher, whose entry project
 *    extends a package: only the first run starts anything. The second adopts
 *    the parked build and reads an ordinary project's config once more to
 *    record it; the third parses it only in the config reader
 *    (samchon/ttsc#2456).
 *
 * @evidence contracts/testing.md#behavioral-verification The production expansion, record store and launcher preparation run over real files; the authored compiler lists what lies on disk and counts its commands.
 * @evidence contracts/testing.md#independent-expectations Every list and count is a literal of the edit made before it.
 * @evidence contracts/testing.md#distinguishing-cases Empty lists survive a restart. Invalid rows before or after a real path prevent reuse. A changed input, an unrelated edit, a failed command, a race, a link, a custom compiler and a storeless query are separate cases.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project with its cache. No process starts, and the inspector session ends in finally.
 */
export async function test_project_root_lists_outlive_the_run_that_asked_for_them(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-root-lists-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(
      at(name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  const config = at("tsconfig.lib.json");
  const cacheDir = at("node_modules/.cache/ttsc");
  const open = () =>
    PluginContentIdentities.open({ projectRoot: root, cacheDir, env: {} });
  // Each question opens the store as another process would.
  const ask = (binary?: string, file = config) => {
    let foreign = 0;
    compiler.taken();
    const roots = compiler.run(
      () => ProjectRootFiles.expand(file, binary, {}, open()),
      () => {
        foreign++;
        return { stdout: '{"files":["./src/main.ts"]}' };
      },
    );
    assert.equal(roots.complete, true);
    return [
      compiler.taken().length + foreign,
      ...[...roots.files]
        .map((file) => path.relative(root, file).replaceAll(path.sep, "/"))
        .sort(),
    ];
  };

  // 1. One state, one question.
  write("package.json", { name: "app" });
  const lib = { extends: "./tsconfig.base.json", include: ["src"] };
  write("tsconfig.base.json", { compilerOptions: { strict: true } });
  write("tsconfig.lib.json", lib);
  write("src/main.ts", "export const main = 1;\n");
  write("src/nested/deep.ts", "export const deep = 1;\n");
  assert.notEqual(open(), undefined);
  const start = ["src/main.ts", "src/nested/deep.ts"];
  assert.deepEqual(ask(), [1, ...start]);
  assert.deepEqual(ask(), [0, ...start]);

  // 2. Every input alone.
  const added = [...start, "src/new/more.ts"];
  for (const [name, move, asked, files] of [
    ["an unmatched file", () => write("src/notes.md", "text"), 0, start],
    [
      "the text of a source",
      () => write("src/main.ts", "export const main = 2;\n"),
      0,
      start,
    ],
    [
      "a new root",
      () => write("src/added.ts", "export {};\n"),
      1,
      ["src/added.ts", ...start],
    ],
    ["an earlier state", () => fs.rmSync(at("src/added.ts")), 0, start],
    [
      "a root in a new directory",
      () => write("src/new/more.ts", "export {};\n"),
      1,
      added,
    ],
    [
      "an inherited option",
      () => write("tsconfig.base.json", { compilerOptions: { allowJs: true } }),
      1,
      added,
    ],
    [
      "a name that option makes a root",
      () => write("src/plain.js", "export {};\n"),
      1,
      added,
    ],
    [
      "a pattern",
      () => write("tsconfig.lib.json", { ...lib, include: ["src", "late"] }),
      1,
      added,
    ],
    [
      "a directory a pattern waits for",
      () => write("late/file.ts", "export {};\n"),
      1,
      ["late/file.ts", ...added],
    ],
    [
      "a link back to its own directory",
      () => fs.symlinkSync(at("src"), at("src/loop"), "junction"),
      1,
      ["late/file.ts", ...added],
    ],
    [
      "the compiler",
      () => fs.appendFileSync(compiler.binary, "another compiler\n"),
      1,
      ["late/file.ts", ...added],
    ],
  ] as const) {
    move();
    assert.deepEqual(ask(), [asked, ...files], name);
    assert.deepEqual(ask(), [0, ...files], `${name}, again`);
  }
  // A pattern can name one file, whose presence alone decides.
  write("tsconfig.lib.json", { ...lib, include: ["late/only.ts"] });
  for (const present of [false, true]) {
    if (present) write("late/only.ts", "export {};\n");
    let asked = 0;
    for (let turn = 0; turn < 2; turn++)
      assert.equal(
        answerCommands(
          () => {
            asked++;
            return {
              stdout: JSON.stringify({
                files: present ? ["late/only.ts"] : [],
              }),
            };
          },
          () => ProjectRootFiles.expand(config, undefined, {}, open()),
        ).files.size,
        present ? 1 : 0,
      );
    assert.equal(asked, 1, `present: ${present}`);
  }

  // 3. Answers that prove nothing.
  write("tsconfig.lib.json", lib);
  write("src/failed.ts", "export {};\n");
  for (const files of [
    ["./src/main.ts", null],
    [1, "./src/main.ts"],
    [""],
    ["bad\0name.ts"],
  ]) {
    const partial = answerCommands(
      () => ({ stdout: JSON.stringify({ files }) }),
      () => ProjectRootFiles.expand(config, undefined, {}, open()),
    );
    assert.equal(partial.complete, false, "accepted a partial root list");
    assert.equal(partial.files.size, 0);
  }
  assert.equal(
    answerCommands(
      () => ({ status: 1 }),
      () => ProjectRootFiles.expand(config, undefined, {}, open()),
    ).complete,
    false,
  );
  assert.deepEqual(ask(), [1, "src/failed.ts", ...added]);
  assert.deepEqual(ask(), [0, "src/failed.ts", ...added]);
  fs.renameSync(at("src/failed.ts"), at("src/early.ts"));
  answerCommands(
    () => {
      write("src/raced.ts", "export {};\n");
      return { stdout: '{"files":["./src/raced.ts"]}' };
    },
    () => ProjectRootFiles.expand(config, undefined, {}, open()),
  );
  fs.rmSync(at("src/raced.ts"));
  assert.deepEqual(ask(), [1, "src/early.ts", ...added]);
  fs.rmSync(at("src/early.ts"));

  // An edit under a literal config path must reach the cache on every host.
  write("tsconfig.lib.json", { include: ["src\\nested"] });
  let listings = 0;
  const nestedFiles = () =>
    answerCommands(
      () => {
        ++listings;
        const files = fs
          .readdirSync(at("src/nested"))
          .map((name) => `./src/nested/${name}`);
        return { stdout: JSON.stringify({ files }) };
      },
      () => ProjectRootFiles.expand(config, undefined, {}, open()),
    ).files;
  const extra = "src/nested/extra.ts";
  assert.equal(nestedFiles().has(at(extra)), false);
  assert.equal(nestedFiles().has(at(extra)), false);
  assert.equal(listings, 1);
  write(extra, "export {};\n");
  assert.equal(nestedFiles().has(at(extra)), true, "missed a new nested root");
  assert.equal(listings, 2);
  fs.rmSync(at(extra));
  write("tsconfig.lib.json", lib);

  // Inputs that cannot be named.
  write("custom/tsc", "");
  const always = (name: string, ...props: Parameters<typeof ask>): void => {
    // The first start of a compiler can make it executable, which moves it.
    for (let turn = 0; turn < 3; turn++)
      assert.equal(ask(...props)[0], 1, name);
  };
  always("a custom compiler", at("custom/tsc"));
  compiler.taken();
  for (let turn = 1; turn <= 2; turn++) {
    compiler.run(() => ProjectRootFiles.expand(config, undefined, {}));
    assert.equal(compiler.commands.length, turn, "no store");
  }
  // A package is looked up again before its list is trusted
  // (samchon/ttsc#2602). The authored compiler reads the preset beside the
  // config, ttsc reads it where the package lies.
  const once = (name: string, file = config): void =>
    assert.deepEqual(
      [ask(undefined, file)[0], ask(undefined, file)[0]],
      [1, 0],
      name,
    );
  const nested = at("nested/tsconfig.json");
  write("preset/tsconfig.json", {});
  write("nested/preset/tsconfig.json", {});
  write("node_modules/preset/tsconfig.json", {});
  write("tsconfig.lib.json", { ...lib, extends: "preset/tsconfig.json" });
  once("a config from a package");
  write("node_modules/preset/tsconfig.json", {
    compilerOptions: { strict: true },
  });
  once("an edited preset");
  write("nested/src/one.ts", "export {};\n");
  write("nested/tsconfig.json", {
    extends: "preset/tsconfig.json",
    include: ["src"],
  });
  once("a config below the package", nested);
  write("nested/node_modules/preset/tsconfig.json", {});
  once("a nearer package", nested);
  write("linked/base.json", {});
  write("tsconfig.lib.json", { ...lib, extends: "linked/base.json" });
  for (const target of ["store/one", "store/two"]) {
    write(`${target}/base.json`, {});
    fs.rmSync(at("node_modules/linked"), { force: true });
    fs.symlinkSync(at(target), at("node_modules/linked"), "junction");
    once(`a package linked to ${target}`);
  }
  write("gated/base.json", {});
  write("node_modules/gated/base.json", {});
  write("node_modules/gated/package.json", {
    exports: { "./base.json": { default: "./base.json" } },
  });
  write("tsconfig.lib.json", { ...lib, extends: "gated/base.json" });
  always("a config behind a condition");
  // Below a linked directory, `..` leaves the link for the compiler and the
  // link's target for the config reader (samchon/ttsc#2557).
  write("store/lib/tsconfig.json", { include: ["../shared"] });
  write("packages/shared/one.ts", "export {};\n");
  fs.symlinkSync(at("store/lib"), at("packages/lib"), "junction");
  const linked = at("packages/lib/tsconfig.json");
  assert.deepEqual(ask(undefined, linked), [1, "packages/shared/one.ts"]);
  write("packages/shared/two.ts", "export {};\n");
  assert.deepEqual(ask(undefined, linked), [
    1,
    "packages/shared/one.ts",
    "packages/shared/two.ts",
  ]);
  write("tsconfig.lib.json", { ...lib, extends: "./packages/lib/base.json" });
  write("store/lib/base.json", {});
  always("a base config below a linked directory");
  write("tsconfig.lib.json", lib);
  if (process.platform !== "win32") {
    fs.renameSync(at("tsconfig.base.json"), at("tsconfig.moved.json"));
    fs.symlinkSync(at("tsconfig.moved.json"), at("tsconfig.base.json"));
    always("a linked config");
    fs.rmSync(at("tsconfig.base.json"));
    fs.renameSync(at("tsconfig.moved.json"), at("tsconfig.base.json"));
  }

  // 4. The launcher selects the entry's project from the stored lists.
  // The entry's project extends a package, whose build is stored all the same.
  fs.unlinkSync(at("src/loop"));
  write("tsconfig.lib.json", { ...lib, extends: "preset/tsconfig.json" });
  write("other.ts", "export {};\n");
  write("tsconfig.other.json", { files: ["other.ts"] });
  write("tsconfig.json", {
    files: [],
    references: [
      { path: "./tsconfig.other.json" },
      { path: "./tsconfig.lib.json" },
    ],
  });
  write("plain/tsconfig.json", { include: ["src"] });
  write("plain/src/main.ts", "export const plain = 1;\n");
  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    for (const [entry, shown] of [
      ["src/main.ts", 3],
      ["plain/src/main.ts", 0],
    ] as const)
      for (const run of ["first", "adopting", "unchanged"]) {
        compiler.settle();
        compiler.taken();
        await session.post("Profiler.takePreciseCoverage");
        const execution = compiler.run(() =>
          prepareExecution(entry, {
            cwd: root,
            cacheDir,
            env: { TTSC_TSGO_BINARY: undefined },
            runtimeCacheKey: "run",
          }),
        );
        const coverage = await session.post("Profiler.takePreciseCoverage");
        const commands = compiler.taken();
        for (const publication of execution.publications) publication.park();
        RuntimeEmitBundle.release();
        fs.rmSync(execution.cleanupDir, { recursive: true });
        if (run === "first") {
          assert.equal(
            commands.filter(({ args }) => args.includes("--showConfig")).length,
            shown,
            entry,
          );
          continue;
        }
        assert.deepEqual(commands, [], entry);
        if (shown !== 0) continue;
        const calls = (name: string): number =>
          coverage.result
            .filter(({ url }) =>
              url.replaceAll("\\", "/").endsWith(`/${name}.ts`),
            )
            .flatMap(({ functions }) => functions)
            .filter(({ functionName }) => functionName === name)
            .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
        assert.notEqual(calls("readProjectConfig"), 0);
        // The run that adopts a parked build records what it rests on, and
        // reads the config that recording must describe once more.
        assert.equal(
          calls("readJsoncFile") - calls("readProjectConfig"),
          run === "adopting" ? 1 : 0,
          run,
        );
      }
    await session.post("Profiler.stopPreciseCoverage");
  } finally {
    session.disconnect();
  }
}
