import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RegisteredRuntime } from "../../../../../packages/ttsc/src/launcher/internal/RegisteredRuntime";
import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies that the roots a program loads under `ttsc/register` compile their
 * project once, that a broken project stops each of them, and that the host's
 * exit stores every build and leaves nothing running.
 *
 * Each script outside `include` checks the whole project first. Before the
 * unused project build was released at once, every such root compiled it
 * again.
 *
 * 1. Prepare two excluded scripts and a selected root of one project.
 * 2. Break the project and prepare a third script.
 * 3. End the host, and prepare the first script in another one.
 * 4. Fail a preparation, then edit the script, beside two noted dependencies, and
 *    end the hosts by status.
 *
 * @evidence contracts/testing.md#behavioral-verification The production runtime prepares, parks, adopts, starts workers and cleans up over real files; only the compiler's answers and the operating system are passed in.
 * @evidence contracts/testing.md#independent-expectations Only the project is common to two excluded scripts, so the first costs two compiles, the second one and a selected root none.
 * @evidence contracts/testing.md#distinguishing-cases Excluded and selected roots, a project error, a stored and an edited start, a dependency's own compile, a shared worker set, and complete and interrupted hosts are separate steps.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts no process; it ends every host it created.
 */
export async function test_registered_roots_share_the_checked_project_until_the_host_exits(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-register-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  write("package.json", '{"name":"app"}');
  write("tsconfig.json", '{"include":["src"]}');
  write("src/index.ts", "export const index = 1;\n");
  for (const name of ["first", "second", "third"])
    write(`scripts/${name}.ts`, `export const ${name} = 1;\n`);
  for (const name of ["one", "two"]) write(`${name}/tsconfig.json`, "{}");
  const prepare = async (runtime: RegisteredRuntime, name: string) => {
    compiler.settle();
    compiler.taken();
    const manifest = compiler.run(() => runtime.prepareEntry(at(name)));
    return {
      manifest,
      compiled: compiler
        .taken()
        .filter(({ args }) => args.includes("--listEmittedFiles")).length,
    };
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK", "exit"] as const;
  const listeners = (): number[] =>
    signals.map((signal) => process.listenerCount(signal));
  const before = listeners();

  const system = new AuthoredLauncherSystem();
  const host = new RegisteredRuntime(system);
  const first = await prepare(host, "scripts/first.ts");
  const second = await prepare(host, "scripts/second.ts");
  const index = await prepare(host, "src/index.ts");
  assert.deepEqual(
    [first.compiled, second.compiled, index.compiled],
    [2, 1, 0],
  );
  const runs = [first, second, index].map(({ manifest }) => manifest.runDir!);
  assert.equal(new Set(runs).size, 3, "each root owns its run");
  for (const [{ manifest }, name] of [
    [first, "first"],
    [second, "second"],
    [index, "index"],
  ] as const) {
    assert.equal(path.basename(manifest.entryFile!), `${name}.js`);
    assert.equal(manifest.tsconfig, at("tsconfig.json"));
    assert.equal(manifest.depCacheDir, path.join(manifest.runDir!, "deps"));
  }

  write("src/index.ts", 'export const index: number = "text";\n');
  await assert.rejects(
    () => prepare(host, "scripts/third.ts"),
    /project check failed/,
    "an error anywhere in the project stops the script",
  );
  write("src/index.ts", "export const index = 1;\n");

  assert.deepEqual(listeners(), before, "the program keeps its own signals");
  for (const dependency of ["one", "two"])
    RuntimeDependencyPrebuild.note(runs[1]!, at(`${dependency}/tsconfig.json`));
  host.finish(0);
  for (const run of runs) assert.equal(fs.existsSync(run), false);
  assert.equal(system.workers.length, 0, "no dependency was known yet");

  // The next host adopts both builds. The first dependency it compiles starts
  // a worker for the other one, once for all of its roots.
  const next = new RegisteredRuntime(system);
  const again = await prepare(next, "scripts/first.ts");
  await prepare(next, "scripts/second.ts");
  assert.equal(again.compiled, 0);
  assert.equal(system.workers.length, 0);
  next.compileDependency(at("unlisted/tsconfig.json"));
  assert.equal(system.workers.length, 0);
  next.compileDependency(at("one/tsconfig.json"));
  next.compileDependency(at("two/tsconfig.json"));
  assert.deepEqual(
    system.workers.map(({ args }) => args.slice(2)),
    [[at("two/tsconfig.json")]],
  );
  const [worker] = system.workers;
  const run = again.manifest.runDir!;
  assert.deepEqual(worker!.options.env, {
    ...process.env,
    TTSX_RUNTIME_CACHE_DIR: worker!.options.env!.TTSX_RUNTIME_CACHE_DIR,
    TTSX_RUNTIME_MANIFEST: path.join(run, "prebuild-manifest.json"),
    TTSX_RUNTIME_PREBUILD: "1",
    TTSX_RUNTIME_RUN_DIR: run,
    TTSX_RUNTIME_RUNS_DIR: path.dirname(run),
  });
  assert.equal(system.childOf(worker!).unreferenced, true);
  // An interrupted host may not have reached its dependencies.
  next.finish(130);
  assert.deepEqual(system.childOf(worker!).signals, ["SIGKILL"]);
  assert.equal(fs.existsSync(run), false);

  // The workers of a preparation that fails end with it: no later call would.
  system.workers.length = 0;
  write("src/index.ts", 'export const index: number = "text";\n');
  const broken = new RegisteredRuntime(system);
  await assert.rejects(() => prepare(broken, "scripts/first.ts"));
  assert.deepEqual(
    system.workers.map((request) => system.childOf(request).signals),
    [["SIGKILL"], ["SIGKILL"]],
  );
  broken.finish(1);
  write("src/index.ts", "export const index = 1;\n");

  // An edited script compiles alone, and both noted dependencies beside it. A
  // complete host that served none replaces the list by an empty one.
  system.workers.length = 0;
  write("scripts/first.ts", "export const first = 2;\n");
  const edited = new RegisteredRuntime(system);
  assert.equal((await prepare(edited, "scripts/first.ts")).compiled, 1);
  assert.deepEqual(system.workers.flatMap(({ args }) => args.slice(2)).sort(), [
    at("one/tsconfig.json"),
    at("two/tsconfig.json"),
  ]);
  edited.finish(0);
  system.workers.length = 0;
  write("scripts/first.ts", "export const first = 3;\n");
  const last = new RegisteredRuntime(system);
  await prepare(last, "scripts/first.ts");
  assert.equal(system.workers.length, 0);
  last.finish(0);
  assert.deepEqual(listeners(), before);
}
