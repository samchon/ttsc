import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Worker, parentPort, workerData } from "node:worker_threads";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { installRuntimeHooks } from "../../../../../packages/ttsc/src/launcher/internal/runtime/installRuntimeHooks";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies failed publication releases only its restored dependency (#3552).
 *
 * 1. Publish two projects and restore the first under another run.
 * 2. Read that bundle and block the second dependency's marker rename.
 * 3. Check the surviving index and reader after the failed generation is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification Real prebuilds restore the stored bundles. An occupied marker directory refuses publication after inventory.
 * @evidence contracts/testing.md#independent-expectations Neither restore may compile. The surviving reader keeps its descriptor and original bytes. The private index map exposes retention after removal.
 * @evidence contracts/testing.md#distinguishing-cases The first restored dependency publishes successfully and has an active reader. The second fails before any module reads it.
 * @evidence contracts/testing.md#execution-ownership Two joined threads isolate run manifests and module caches. AuthoredCompiler answers commands in process over the unit's private temporary project.
 */
export async function test_dependency_prebuild_releases_abandoned_bundles(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("prebuild-"));
  const cache = path.join(root, "cache");
  for (const name of ["good", "blocked"]) {
    const project = path.join(root, name);
    fs.mkdirSync(project);
    fs.writeFileSync(
      path.join(project, "tsconfig.json"),
      '{"compilerOptions":{"rootDir":"."},"files":["x.ts"]}',
    );
    fs.writeFileSync(path.join(project, "x.ts"), "export const x = 1;");
  }
  const env = { ...process.env };
  const overrides = [
    "TTSC_CACHE_DIR",
    "TTSC_TSGO_BINARY",
    "TTSC_PLUGIN_DESCRIPTOR_LOAD",
    "TTSX_DISABLE_CACHE",
    "TTSX_RUNTIME_MANIFEST",
    "TTSX_RUNTIME_PREBUILD",
    "TTSX_RUNTIME_RUN_DIR",
  ];
  for (const name of Object.keys(env))
    if (overrides.includes(name.toUpperCase())) delete env[name];
  for (const name of ["seed", "restore"]) {
    const run = path.join(root, name);
    const manifest = path.join(run, "prebuild-manifest.json");
    fs.mkdirSync(run);
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        depCacheDir: path.join(run, "deps"),
        emitDir: path.join(run, "prebuild"),
        emittedSources: {},
        orphanCacheDir: path.join(cache, "orphans"),
        plugins: false,
        projectRoot: root,
        rootDir: root,
      }),
    );
    const thread = new Worker(new URL(import.meta.url), {
      env: {
        ...env,
        TTSC_CACHE_DIR: cache,
        TTSX_RUNTIME_MANIFEST: manifest,
        TTSX_RUNTIME_PREBUILD: "1",
        TTSX_RUNTIME_RUN_DIR: run,
      },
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
    assert.ok(completed, "dependency bundle assertions did not complete");
  }
}

async function checkBundles(): Promise<void> {
  const run = process.env.TTSX_RUNTIME_RUN_DIR!;
  const root = path.dirname(run);
  const deps = path.join(run, "deps");
  const restore = path.basename(run) === "restore";
  const compiler = new AuthoredCompiler(root, restore);
  const build = (name: string) => {
    compiler.settle();
    compiler.run(() =>
      installRuntimeHooks.prebuild(path.join(root, name, "tsconfig.json")),
    );
  };
  build("good");
  if (!restore) {
    await compiler.run(() => installRuntimeHooks.publishPrebuilt());
    build("blocked");
    await compiler.run(() => installRuntimeHooks.publishPrebuilt());
    return;
  }
  const good = fs.readdirSync(deps).find((name) => name.endsWith(".json"));
  assert.ok(good);
  const blocked = fs
    .readdirSync(path.join(root, "seed", "deps"))
    .find((name) => name.endsWith(".json") && name !== good);
  assert.ok(blocked);
  fs.mkdirSync(path.join(deps, blocked));
  const marker = JSON.parse(fs.readFileSync(path.join(deps, good), "utf8"));
  assert.equal(marker.bundledOutputs, true);
  const [active] = RuntimeEmitBundle["validated"].values();
  assert.ok(active);
  const { bundle } = active;
  const output = path.join(bundle.root, marker.outputs[0]);
  try {
    const bytes = bundle.read(output);
    assert.ok(bytes);
    assert.throws(() => build("blocked"), { syscall: "rename" });
    assert.equal(
      compiler.commands.some(({ args }) => args.includes("--listEmittedFiles")),
      false,
      "a dependency recompiled instead of restoring its bundle",
    );
    const abandoned = path.join(deps, path.basename(blocked, ".json"));
    assert.deepEqual(fs.readdirSync(abandoned), []);
    assert.equal(RuntimeEmitBundle["validated"].get(bundle.root), active);
    assert.notEqual(bundle["descriptor"], undefined);
    assert.equal(bundle.read(output), bytes);
    assert.equal(
      RuntimeEmitBundle["validated"].size,
      1,
      "failed dependency publication retained its bundle index",
    );
  } finally {
    RuntimeEmitBundle.release(bundle.root);
  }
}

if (workerData === import.meta.url) {
  await checkBundles();
  parentPort!.postMessage(import.meta.url);
}
