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
 * 2. Prepare with the store, and with each way to go without it.
 * 3. Fail a build while another process owns its run, then fail it alone.
 * 4. Let the compiler write outputs without reporting them.
 * 5. Turn a run in system temp into a project before its compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The production preparation names, claims, compiles and cleans up over real files; only the compiler's answers are authored.
 * @evidence contracts/testing.md#independent-expectations The refused names, the directories and the kept file are written out here.
 * @evidence contracts/testing.md#distinguishing-cases Seven names, a stored and three unstored runs, a failure with and without another owner, unreported outputs, and a marked run in system temp.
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
  ) => {
    compiler.settle();
    return compiler.run(() =>
      prepareExecution("src/main.ts", {
        cwd: root,
        cacheDir: at(".cache"),
        runtimeCacheKey,
        ...options,
        env: { TTSC_TSGO_BINARY: undefined, ...options.env },
      }),
    );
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
    for (const publication of execution.publications) publication.park();
    fs.rmSync(execution.cleanupDir, { recursive: true });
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
  assert.throws(() => prepare("alone"), /ttsx: project check failed/);
  assert.equal(fs.existsSync(path.join(runs, "alone")), false);

  // 4. Outputs that no report assigns to a source are not run.
  write("src/main.ts", "export const main = 2;\n");
  compiler.interfere = () => ({ stdout: "" });
  assert.throws(() => prepare("silent"), {
    message: `ttsx: selected emitting producer cannot provide source ownership for ${JSON.stringify(at("tsconfig.json"))}`,
  });
  assert.equal(fs.existsSync(path.join(runs, "silent")), false);

  // 5. Without a place for the default cache, a run lies in system temp. One
  // that becomes a project before its compile is neither written nor removed.
  write("node_modules/.cache", "no directory");
  let system: { cacheDir: string; processDir: string } | undefined;
  try {
    compiler.taken();
    assert.throws(
      () =>
        prepare("system", {
          cacheDir: undefined,
          env: { TTSC_CACHE_DIR: undefined },
          onRuntimeDirectory: (run) => {
            system = run;
            fs.writeFileSync(path.join(run.processDir, "go.work"), "go 1.26\n");
          },
        }),
      /ttsx: unsafe system runtime output: /,
    );
    assert.ok(system);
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
