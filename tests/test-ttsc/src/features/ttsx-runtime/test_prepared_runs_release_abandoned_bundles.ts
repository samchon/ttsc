import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parentPort, Worker, workerData } from "node:worker_threads";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { RegisteredRuntime } from "../../../../../packages/ttsc/src/launcher/internal/RegisteredRuntime";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { runtimeRunKey } from "../../../../../packages/ttsc/src/launcher/internal/runtime/runtimeRunKey";
import { systemRuntimeCachePath } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeCachePath";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies a host can give up one checked emit without losing another (#3309).
 *
 * 1. Store a project and read an independent run through two bundle indexes.
 * 2. Prepare excluded entries that succeed and fail under fresh run keys.
 * 3. Launch a direct run, then release the independent run's two readers.
 * 4. Block two registered manifest writes around a successful registration.
 *
 * @evidence contracts/testing.md#behavioral-verification Preparation stores and restores real bundles. An existing file refuses the managed manifest's exclusive creation.
 * @evidence contracts/testing.md#independent-expectations Only a selected emit has a reader. The private maps expose retention after the run directory is gone. A separate reader must still serve its original bytes.
 * @evidence contracts/testing.md#distinguishing-cases Parked and deferred entries, failed checks, two readers of one run and both new and shared registrations exercise separate retirement paths.
 * @evidence contracts/testing.md#execution-ownership The unit joins one guarded thread that drives the compiler and launcher in process. It keeps the unit's temporary folders and removes launcher overrides from its own environment.
 */
export async function test_prepared_runs_release_abandoned_bundles(): Promise<void> {
  // RegisteredRuntime takes its compiler and cache from the process. Keep the
  // unit worker's private temporary folders but never use a caller's cache.
  const env = { ...process.env };
  const overrides = [
    "TTSC_CACHE_DIR",
    "TTSC_TSGO_BINARY",
    "TTSC_PLUGIN_DESCRIPTOR_LOAD",
    "TTSX_DISABLE_CACHE",
  ];
  for (const name of Object.keys(env))
    if (overrides.includes(name.toUpperCase())) delete env[name];
  const thread = new Worker(new URL(import.meta.url), {
    env,
    workerData: import.meta.url,
  });
  let completed = false;
  let failure: unknown;
  thread.once("message", (message) => {
    completed = message === import.meta.url;
  });
  thread.once("error", (error) => {
    failure = error;
  });
  const code = await new Promise<number>((resolve) =>
    thread.once("exit", resolve),
  );
  if (failure !== undefined) throw failure;
  assert.equal(code, 0);
  assert.ok(completed, "bundle assertions did not complete");
}

async function checkBundles(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-abandoned-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, name);
  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  write("package.json", '{"name":"app"}');
  write("tsconfig.json", '{"include":["src"]}');
  write("src/main.ts", "export const main = 1;\n");
  write("scripts/tool.ts", "export const tool = 1;\n");
  write("scripts/bad.ts", 'export const bad: number = "text";\n');
  const prepare = (
    store: string,
    key: string,
    entry = "src/main.ts",
    park?: true,
  ) => {
    compiler.settle();
    compiler.taken();
    return compiler.run(() =>
      prepareExecution(entry, {
        cwd: root,
        cacheDir: at(store),
        runtimeCacheKey: key,
        parkRuntimeBuilds: park,
        env: { TTSC_TSGO_BINARY: undefined },
      }),
    );
  };
  for (const store of ["independent", "selected"]) {
    const cold = prepare(store, "cold");
    assert.equal(cold.publications.length, 1);
    for (const publication of cold.publications)
      for (;;) {
        const step = compiler.run(() => publication.step());
        if (step === true) break;
        if (step !== false) await step;
      }
    fs.rmSync(cold.cleanupDir, { recursive: true });
  }
  const active = prepare("independent", "active");
  try {
    assert.equal(active.bundledOutputs, true);
    const first = RuntimeEmitBundle.shared(active.emitDir)!;
    const bytes = first.read(active.entryFile);
    assert.ok(bytes);
    const second = RuntimeEmitBundle.open(active.emitDir)!;
    assert.notEqual(second, first);
    assert.equal(second.read(active.entryFile), bytes);

    const empty = (): void => {
      const prefix = at("selected") + path.sep;
      for (const directory of RuntimeEmitBundle["validated"].keys())
        assert.ok(
          !directory.startsWith(prefix),
          "unused project bundle survived entry selection",
        );
      assert.equal(RuntimeEmitBundle.shared(active.emitDir), second);
      assert.equal(first.read(active.entryFile), bytes);
      assert.equal(second.read(active.entryFile), bytes);
    };
    for (const park of [undefined, true] as const) {
      const key = park ? "park" : "defer";
      const tool = prepare("selected", key, "scripts/tool.ts", park);
      try {
        assert.equal(path.basename(tool.entryFile), "tool.js");
        const builds = compiler
          .taken()
          .filter(({ args }) => args.includes("--listEmittedFiles"));
        assert.equal(
          builds.length,
          1,
          "only the excluded script should compile",
        );
        empty();
      } finally {
        for (const publication of tool.publications) publication.abandon();
        fs.rmSync(tool.cleanupDir, { recursive: true });
      }
      assert.throws(
        () => prepare("selected", key + "-bad", "scripts/bad.ts", park),
        /entry check failed/,
      );
      empty();
    }
    const system = new AuthoredLauncherSystem(() => {
      empty();
      return { code: 0 };
    });
    compiler.settle();
    const status = await compiler.run(() =>
      runTtsx(
        ["--cwd", root, "--cache-dir", at("selected"), "src/main.ts"],
        system,
      ),
    );
    assert.equal(status, 0, system.printed.stderr);
    assert.equal(system.programs.length, 1);
    empty();
    prepareExecution.abandon(active);
    assert.equal(first["descriptor"], undefined);
    assert.equal(second["descriptor"], undefined);
    assert.equal(RuntimeEmitBundle["validated"].has(first.root), false);
  } finally {
    RuntimeEmitBundle.release();
  }

  // A file in place of the workspace cache selects guarded system storage.
  fs.rmSync(at("node_modules/.cache"), { force: true, recursive: true });
  write("node_modules/.cache", "occupied");
  const host = new RegisteredRuntime(new AuthoredLauncherSystem());
  let run: string | undefined;
  let cache: string | undefined;
  const block = (): void => {
    run = undefined;
    compiler.interfere = (reply) => {
      const output = /^TSFILE: (.+\.js)$/m.exec(String(reply.stdout))?.[1];
      assert.ok(output);
      const parts = output.split(path.sep);
      const index = parts.findIndex((part) =>
        part.startsWith(`register-${runtimeRunKey()}-`),
      );
      assert.ok(index > 1);
      assert.equal(parts[index - 1], "project");
      assert.equal(parts[index + 1], "fs");
      run = parts.slice(0, index + 1).join(path.sep);
      const selected = path.dirname(path.dirname(run));
      assert.equal(
        selected,
        systemRuntimeCachePath(root, path.dirname(path.dirname(selected))),
      );
      cache = selected;
      fs.writeFileSync(path.join(run, "runtime-manifest.json"), "occupied");
      return reply;
    };
    compiler.settle();
    assert.throws(
      () => compiler.run(() => host.prepareEntry(at("src/main.ts"))),
      { code: "EEXIST" },
    );
    assert.ok(run);
    assert.equal(fs.existsSync(run), false);
  };
  try {
    block();
    assert.equal(host["directories"].size, 0);
    assert.equal(host["prebuilds"].size, 0);
    const accepted = compiler.run(() => host.prepareEntry(at("src/main.ts")));
    const [selection] = host["prebuilds"].values();
    assert.ok(selection);
    write("src/main.ts", "export const main = 2;\n");
    block();
    assert.deepEqual([...host["directories"].keys()], [accepted.runDir]);
    assert.deepEqual([...host["prebuilds"].values()], [selection]);
    assert.deepEqual(selection.directories, [accepted.runDir]);
  } finally {
    host.finish(0);
    if (cache !== undefined)
      for (const directory of [cache, `${cache}.lock`])
        fs.rmSync(directory, { force: true, recursive: true });
  }
}

if (workerData === import.meta.url) {
  await checkBundles();
  parentPort!.postMessage(import.meta.url);
}
