import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import type { BunLikePlugin } from "../../../../../packages/unplugin/src/core/bun/BunLikePlugin";
import type { TtscBunLoaderOptions } from "../../../../../packages/unplugin/src/core/bun/TtscBunLoaderOptions";
import { registerOptions } from "../../../../../packages/unplugin/src/core/bun/registerOptions";
import { createEsbuildOptions } from "../../../../../packages/unplugin/src/core/esbuild/createEsbuildOptions";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { createRollupCachedModuleProof } from "../../../../../packages/unplugin/src/core/rollup/createRollupCachedModuleProof";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a loader host that refuses one step can take the next one, and that
 * what it had learned before the refusal is not lost.
 *
 * A failed module needs the watches of its last good build, or the repair never
 * arrives. A registration or a refresh that counted as done after it failed
 * would leave the rest of the session without the adapter.
 *
 * 1. Refuse a Bun registration once, and hand over options nobody can copy.
 * 2. Load a module with esbuild, fail its next two loads and end the build.
 * 3. Refuse the first registration of a stored record in a Turbopack session.
 * 4. Ask Rollup's cache for a module whose record needs a new workspace, before
 *    and after its next delivery.
 *
 * @evidence contracts/testing.md#behavioral-verification The adapters run against host doubles with a real record and real source files.
 * @evidence contracts/testing.md#independent-expectations Each refusal comes from the unit, so it knows which error the host sees and which files a repair can come through.
 * @evidence contracts/testing.md#distinguishing-cases Every refused step is repeated without the refusal, and it must then succeed.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The compile and the watch are supplied operations, and no bundler starts.
 */
export async function test_loader_hosts_recover_from_a_refused_step(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": "{}",
      "main.ts": "export {};\n",
      "style.ts": "export {};\n",
    }),
  );
  const at = (name: string): string => path.join(root, name);
  assertBun();
  await assertEsbuild(at);
  assertTurbopack(root);
  assertRollup(root);
}

function assertBun(): void {
  const installed: BunLikePlugin[] = [];
  let refusals = 1;
  const runtime = {
    plugin: (plugin: BunLikePlugin): void => {
      if (refusals-- > 0) throw new Error("the runtime is not ready");
      installed.push(plugin);
    },
  };
  assert.throws(() => registerOptions(runtime), /the runtime is not ready/);
  registerOptions(runtime);
  registerOptions(runtime);
  assert.equal(installed.length, 1, "one plugin after the refusal");
  assert.throws(
    () =>
      registerOptions(runtime, {
        plugins: [{ transform: () => undefined }],
      } as unknown as TtscBunLoaderOptions),
    { name: "TypeError", message: /structured-cloneable/ },
  );
}

async function assertEsbuild(at: (name: string) => string): Promise<void> {
  const record = at("record.json");
  let failure: unknown;
  let closed = 0;
  const bridge = createBridge(
    () => undefined,
    () => void closed++,
  );
  const plugin = createEsbuildOptions(
    resolveOptions({}),
    (file) => file !== at("style.ts"),
    () => bridge,
    async (_file, _source, _options, _aliases, _cache, hooks) => {
      if (failure !== undefined) throw failure;
      hooks!.project!.register({ failed: false, inputs: () => [], record });
      return { code: "compiled", map: null } as never;
    },
    {
      cache: createTtscTransformCache(),
      lease: { acquire: () => undefined, release: () => undefined },
    },
  );
  interface Loaded {
    contents: string;
    errors?: { text: string }[];
    watchFiles: string[];
  }
  let load:
    | ((props: { path: string }) => Promise<Loaded | undefined>)
    | undefined;
  let dispose: (() => void) | undefined;
  plugin.esbuild!.setup!({
    initialOptions: { absWorkingDir: path.dirname(record) },
    onDispose: (callback: () => void) => (dispose = callback),
    onLoad: (_filter: unknown, callback: typeof load) => (load = callback),
    onStart: (callback: () => void) => callback(),
  } as never);
  assert.equal(await load!({ path: at("style.ts") }), undefined);
  const good = await load!({ path: at("main.ts") });
  assert.match(good!.contents, /^compiled/);
  assert.deepEqual(good!.watchFiles.sort(), [at("main.ts"), record]);
  for (const [thrown, text] of [
    [new Error("the compile failed"), "the compile failed"],
    ["no error object", "no error object"],
  ]) {
    failure = thrown;
    const failed = await load!({ path: at("main.ts") });
    assert.deepEqual(
      failed!.errors?.map((error) => error.text),
      [text],
    );
    assert.equal(failed!.contents, "");
    assert.deepEqual(failed!.watchFiles.sort(), [at("main.ts"), record]);
  }
  dispose!();
  dispose!();
  assert.equal(closed, 1);
}

function assertTurbopack(root: string): void {
  const toolDirectory = path.join(root, ".ttsc");
  write(root, path.join(toolDirectory, PROJECT_RECORD_DIRECTORY, "one.json"));
  const registered: string[] = [];
  let refusals = 1;
  const state = createTurbopackWatchState({
    openBridge: () =>
      createBridge((file) => {
        if (refusals-- > 0) throw new Error("the watch is not ready");
        registered.push(path.basename(file));
      }),
  });
  const prepare = () =>
    state.prepare({
      canWatch: true,
      compilerArguments: identity(),
      projectRoot: root,
      toolDirectory,
      watching: true,
    });
  assert.throws(prepare, /the watch is not ready/);
  assert.deepEqual(registered, []);
  prepare();
  prepare();
  assert.deepEqual(registered, ["one.json"], "refreshed once, when it could");
}

function assertRollup(root: string): void {
  const file = path.join(root, "rollup.json");
  const digest = write(root, file, { workspaceReplayRequired: true });
  const proof = createRollupCachedModuleProof(
    "ttsc",
    () => true,
    () => "options",
    () => undefined,
  );
  const deliver = (current: string) =>
    proof.deliver({ options: "options", record: { digest: current, file } });
  const moved = (meta: Record<string, unknown>) =>
    proof.moved({ id: "main.ts", meta });
  const before = deliver(digest);
  proof.begin();
  assert.equal(moved(before), true, "the workspace has to be resolved anew");
  assert.equal(moved(before), true);
  const after = deliver(digestOf(file));
  assert.equal(moved(after), false, "the delivery resolved it");
  assert.equal(moved(before), true, "the older one still has to run");

  const asked: unknown[] = [];
  const watching = createRollupCachedModuleProof(
    "ttsc",
    () => true,
    () => "options",
    () => ({
      owes: (_record, module) => {
        asked.push(module?.file);
        return false;
      },
    }),
  );
  assert.equal(watching.moved({ id: "main.ts", meta: before }), false);
  assert.deepEqual(asked, ["main.ts"], "an id is a file unless told otherwise");
}

/** A bridge that answers registrations as the unit decides. */
function createBridge(
  register: (file: string) => void,
  close: () => void = () => undefined,
): HostWatchBridge {
  return {
    begin: () => 1,
    changed: () => undefined,
    close: async () => close(),
    compiled: () => undefined,
    owes: () => false,
    register: (file) => {
      register(file);
      return undefined;
    },
  };
}

function identity(): string {
  return captureCompilerArguments(resolveCompilerEnvironment()).identity;
}

function digestOf(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** Write the record of a project that did not change, and tell its digest. */
function write(
  root: string,
  file: string,
  extra: { workspaceReplayRequired?: true } = {},
): string {
  writeProjectRecordFile(file, {
    compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
    inputs: {},
    membership: null,
    root,
    signal: 0,
    tsconfig: path.join(root, "tsconfig.json"),
    ...extra,
  });
  return digestOf(file);
}
