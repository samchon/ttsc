import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies where a prepared run may lie, when it may use the store of builds,
 * and that its failure removes nothing another process still uses.
 *
 * A run's name becomes a directory that is removed as a whole. A name that
 * leads elsewhere removes that place, and a directory taken from a worker that
 * still builds in it breaks the worker.
 *
 * 1. Ask for runs whose names are no plain directory name.
 * 2. Prepare with the store, and with each way to go without it. Prepare an
 *    entry outside its project, also while the compiler's manifest goes, one of
 *    a project without output, one without output of its own, and a watch.
 *    Collect the default cache alone.
 * 3. Fail a build while another process owns its run, then fail it alone.
 * 4. Let the compiler write outputs without reporting them.
 * 5. Turn a run in system temp into a project before its compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The production preparation names, claims, compiles and cleans up over real files; only the compiler's answers are authored.
 * @evidence contracts/testing.md#independent-expectations The refused names, the directories and the kept file are written out here.
 * @evidence contracts/testing.md#distinguishing-cases Seven names, a stored and three unstored runs, a build freed by a living host, a compiler whose manifest goes before the check, an empty project beside an empty entry, a default cache beside a chosen one, a failure of the program and one of the compiler, a failure with and without another owner, unreported outputs, and a marked run in system temp.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and removes the system cache of that project in finally. The parent of this process stands for another owner, and no process starts.
 */
export function test_prepared_runs_follow_their_name_their_store_and_their_owners(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-prepared-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  write("package.json", '{"name":"app"}');
  write("tsconfig.json", '{"include":["src"]}');
  write("src/main.ts", "export const main = 1;\n");
  const runs = at(".cache/project");
  const prepare = (
    runtimeCacheKey: string,
    options: Parameters<typeof prepareExecution>[1] = {},
    entry = "src/main.ts",
  ) => {
    compiler.settle();
    return compiler.run(() =>
      prepareExecution(entry, {
        cwd: root,
        cacheDir: at(".cache"),
        runtimeCacheKey,
        ...options,
        env: { TTSC_TSGO_BINARY: undefined, ...options.env },
      }),
    );
  };
  const end = (execution: ReturnType<typeof prepareExecution>): void => {
    for (const publication of execution.publications) publication.park();
    fs.rmSync(execution.cleanupDir, { recursive: true });
  };

  // 1. A name is one directory below the run index.
  for (const name of ["", ".", "..", "../run", "a/b", "a\\b", "a b"])
    assert.throws(
      () => prepare(name),
      { message: `ttsx: invalid runtime cache key ${JSON.stringify(name)}` },
      name,
    );
  assert.equal(fs.existsSync(at(".cache")), false, "nothing was claimed");

  // 2. A descriptor's run must not store: its project is not the user's.
  for (const [name, options, store] of [
    ["stored", {}, at(".cache/runtime-builds")],
    ["refused", { runtimeCache: false }, undefined],
    ["disabled", { env: { TTSX_DISABLE_CACHE: "1" } }, undefined],
    ["descriptor", { env: { TTSC_PLUGIN_DESCRIPTOR_LOAD: "1" } }, undefined],
  ] as const) {
    const execution = prepare(name, options);
    assert.equal(execution.cleanupDir, path.join(runs, name));
    assert.equal(execution.runtimeBuildCacheDir, store, name);
    assert.equal(
      execution.publications.length,
      store === undefined ? 0 : 1,
      name,
    );
    end(execution);
  }
  const compiles = () =>
    compiler
      .taken()
      .map(({ args }) => args)
      .filter(
        (args) =>
          args.includes("--listEmittedFiles") &&
          !args.includes("--listFilesOnly"),
      );
  // Node maps a served file through the map inside it, so each build has one.
  const emitting = compiles();
  assert.notEqual(emitting.length, 0);
  for (const args of emitting)
    assert.equal(args.includes("--inlineSourceMap"), true, args.join(" "));

  // A host that prepares an entry outside its project keeps that entry's build
  // alone. Another run takes the project's build while the host still lives.
  write("src/main.ts", "export const main = 3;\n");
  write("scripts/tool.ts", "export const tool = 1;\n");
  const host = prepare("host", { parkRuntimeBuilds: true }, "scripts/tool.ts");
  assert.equal(path.basename(host.entryFile), "tool.js");
  assert.deepEqual(host.publications, []);
  assert.equal(compiles().length, 2, "the project, then the entry");
  const next = prepare("next");
  assert.equal(path.basename(next.entryFile), "main.js");
  assert.equal(compiles().length, 0, "the project's build was free");
  end(host);
  end(next);

  // The run finds its compiler once. That one checks the project, compiles the
  // entry and serves the program, although an installation takes its manifest
  // away before the first build (samchon/ttsc#2835).
  write("src/main.ts", "export const main = 4;\n");
  write("scripts/tool.ts", "export const tool = 2;\n");
  const manifest = at("node_modules/typescript/package.json");
  let announced: string | undefined;
  const upgraded = prepare(
    "upgraded",
    {
      onRuntimeDirectory: (run) => {
        announced = run.compiler;
        fs.renameSync(manifest, `${manifest}.old`);
      },
    },
    "scripts/tool.ts",
  );
  fs.renameSync(`${manifest}.old`, manifest);
  assert.equal(path.basename(upgraded.entryFile), "tool.js");
  assert.equal(upgraded.compiler, compiler.binary);
  assert.equal(announced, compiler.binary);
  assert.equal(compiles().length, 2, "one compiler built both");
  end(upgraded);

  // A project of declarations emits nothing, so the entry compiles alone. A
  // declaration as the entry has nothing to run. The project keeps the config of
  // such an entry below dependencies of its own.
  write("types/tsconfig.json", "{}");
  fs.mkdirSync(at("types/node_modules"));
  write("types/kinds.d.ts", "export type Kind = string;\n");
  const declared = prepare("declared", { project: "types/tsconfig.json" });
  assert.equal(path.basename(declared.entryFile), "main.js");
  end(declared);
  assert.throws(
    () =>
      prepare("type", { project: "types/tsconfig.json" }, "types/kinds.d.ts"),
    { message: "ttsx: emitted entry not found for types/kinds.d.ts" },
  );
  assert.equal(fs.existsSync(path.join(runs, "type")), false);

  // A watch inside a response file is refused before a run is claimed.
  write("flags.rsp", "--watch");
  assert.throws(
    () => prepare("watching", { passthrough: ["@flags.rsp"] }),
    /ttsx: --watch is not supported/,
  );
  assert.equal(fs.existsSync(path.join(runs, "watching")), false);

  // ttsc collects its own default cache and leaves a chosen one to its owner.
  const month = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
  for (const [name, cache, chosen, kept] of [
    ["default", "node_modules/.cache/ttsc", undefined, false],
    ["chosen", "chosen", at("chosen"), true],
  ] as const) {
    const old = `${cache}/ttsx-orphan/old.js`;
    write(old, "exports.old = 1;\n");
    fs.utimesSync(at(old), month, month);
    const execution = prepare(name, {
      cacheDir: undefined,
      env: { TTSC_CACHE_DIR: chosen },
    });
    assert.equal(execution.orphanCacheDir, path.dirname(at(old)), name);
    assert.equal(fs.existsSync(at(old)), kept, name);
    end(execution);
  }

  // 3. A failed preparation gives up its own claim, and removes what nobody
  // else has claimed.
  write("src/main.ts", 'export const main: number = "text";\n');
  const shared = path.join(runs, "shared");
  assert.throws(
    () =>
      prepare("shared", {
        onRuntimeDirectory: ({ processDir }) => {
          assert.equal(processDir, shared);
          assert.equal(ProcessOwnedDirectory.ownership(processDir), "live");
          ProcessOwnedDirectory.admit(processDir, process.ppid);
          fs.writeFileSync(path.join(processDir, "worker.txt"), "in use");
        },
      }),
    /ttsx: project check failed/,
  );
  assert.equal(
    fs.readFileSync(path.join(shared, "worker.txt"), "utf8"),
    "in use",
    "the run of a worker stays",
  );
  ProcessOwnedDirectory.relinquish(shared, process.ppid);
  assert.equal(
    ProcessOwnedDirectory.ownership(shared),
    "unowned",
    "the failed run holds no claim",
  );
  fs.rmSync(shared, { recursive: true });
  assert.throws(
    () => prepare("alone"),
    /^Error: ttsx: project check failed for .+\n[^]*TS2322/,
  );
  assert.equal(fs.existsSync(path.join(runs, "alone")), false);
  // A compiler that broke says why on its error stream.
  compiler.interfere = () => ({ status: 3, stderr: "panic: no memory\n" });
  assert.throws(() => prepare("broken"), /panic: no memory/);

  // 4. Outputs that no report assigns to a source are not run.
  write("src/main.ts", "export const main = 2;\n");
  compiler.interfere = () => ({ stdout: "" });
  assert.throws(() => prepare("silent"), {
    message: `ttsx: selected emitting producer cannot provide source ownership for ${JSON.stringify(at("tsconfig.json"))}`,
  });
  assert.equal(fs.existsSync(path.join(runs, "silent")), false);

  // 5. Without a place for the default cache, a run lies in system temp. One
  // that becomes a project before its compile is neither written nor removed.
  fs.rmSync(at("node_modules/.cache"), { force: true, recursive: true });
  write("node_modules/.cache", "no directory");
  let system: { cacheDir: string; processDir: string } | undefined;
  try {
    compiler.taken();
    const mark = (name: string): void =>
      assert.throws(
        () =>
          prepare(name, {
            cacheDir: undefined,
            env: { TTSC_CACHE_DIR: undefined },
            onRuntimeDirectory: (run) => {
              system = run;
              fs.writeFileSync(
                path.join(run.processDir, "go.work"),
                "go 1.26\n",
              );
            },
          }),
        /ttsx: unsafe system runtime output: /,
      );
    mark("system");
    assert.ok(system);
    // ttsc chose this cache too, so it collects it (samchon/ttsc#2862).
    const orphan = path.join(system.cacheDir, "ttsx-orphan", "old.js");
    fs.mkdirSync(path.dirname(orphan));
    fs.writeFileSync(orphan, "exports.old = 1;\n");
    fs.utimesSync(orphan, month, month);
    // The caches beside it are collected once a day, which this file dates.
    const collected = path.join(path.dirname(system.cacheDir), ".gc-last-run");
    fs.rmSync(collected, { force: true });
    mark("later");
    assert.equal(fs.existsSync(orphan), false);
    assert.equal(fs.existsSync(collected), true);
    assert.ok(!system.cacheDir.startsWith(root + path.sep));
    assert.equal(
      compiler.taken().some(({ args }) => args.includes("--listEmittedFiles")),
      false,
      "nothing compiled",
    );
    assert.equal(fs.existsSync(path.join(system.processDir, "fs")), false);
    assert.equal(
      fs.readFileSync(path.join(system.processDir, "go.work"), "utf8"),
      "go 1.26\n",
    );
  } finally {
    if (system !== undefined)
      for (const directory of [system.cacheDir, `${system.cacheDir}.lock`])
        fs.rmSync(directory, { force: true, recursive: true });
  }
}
