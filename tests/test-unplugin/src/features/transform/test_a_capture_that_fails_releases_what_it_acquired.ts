import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { captureTransformGeneration } from "../../../../../packages/unplugin/src/core/transform/generation/captureTransformGeneration";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies a capture that fails at any stage releases all it acquired by then.
 *
 * A capture opens folders, a lock and three kinds of watches one after another.
 * What one failed attempt leaves open stays for the life of the dev server, and
 * a lock that it leaves makes every other worker wait.
 *
 * 1. Fail a capture before its first watch, after it took the lock, in its
 *    compile, after its compile, and with every watch open.
 * 2. Assert the original error, no open watch, no temporary folder and no lock.
 * 3. Capture the same project again, and assert that it waits for nobody and
 *    compiles.
 * 4. Assert that this generation keeps its watches and one folder, and that its
 *    disposal ends them.
 *
 * @evidence contracts/testing.md#behavioral-verification The whole capture runs over a real project, a real store and real temporary folders. The compiler and the watches are supplied.
 * @evidence contracts/testing.md#independent-expectations Each row counts the watches that are open when it throws. Everything else is zero, because a capture that threw has no owner to hand anything to.
 * @evidence contracts/testing.md#distinguishing-cases Five stages hold none, one or several watches. The capture that succeeds shows that the same folders and watches stay when an owner exists.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns its project and its store, and no process, system watch or compiler starts.
 */
export async function test_a_capture_that_fails_releases_what_it_acquired(): Promise<void> {
  const ledger = new TestFailureLedger();
  const failure = new Error("the stage failed");
  const refuse = (): never => {
    throw failure;
  };
  for (const [name, stage, holds] of [
    [
      "options that no config can state",
      () => ({ compilerOptions: { strict: { toJSON: refuse } } }),
      (open) => open === 0,
    ],
    [
      "a reset while it claims the state",
      () => {
        const session = new AbortController();
        return {
          sessionEnd: session.signal,
          filesystem: {
            storeIO: {
              ...fs.promises,
              // The claim looks for a publication before and after the lock.
              readFile: async (
                ...props: Parameters<typeof fs.promises.readFile>
              ) => {
                session.abort(failure);
                return fs.promises.readFile(...props);
              },
            } as typeof fs.promises,
          },
        };
      },
      (open) => open === 1,
    ],
    [
      "a compile that throws",
      () => ({ filesystem: { compile: async () => refuse() } }),
      (open) => open === 1,
    ],
    [
      "toolchain readings that throw after the compile",
      () => ({
        filesystem: {
          buildEnvironments: {
            cachedAll: refuse,
            prepare: refuse,
            read: refuse,
          },
        },
      }),
      (open) => open === 1,
    ],
    [
      "a report that throws with every watch open",
      () => ({ currentSource: "export {};\n", notice: refuse }),
      (open) => open > 1,
    ],
  ] as [string, () => Stage, (open: number) => boolean][])
    await ledger.rowAsync(name, () => assertStage(stage(), failure, holds));
  ledger.throwIfFailed("a failed capture left something behind");
}

/** What a row changes in an otherwise good capture. */
interface Stage {
  compilerOptions?: Record<string, unknown>;
  currentSource?: string;
  filesystem?: Partial<TtscTransformFilesystemOperations>;
  notice?: () => void;
  sessionEnd?: AbortSignal;
}

async function assertStage(
  stage: Stage,
  failure: Error,
  holds: (open: number) => boolean,
): Promise<void> {
  const open = new Set<object>();
  let most = 0;
  let waits = 0;
  const folders = new Set<string>();
  const project = createSuppliedCompilerProject();
  const store = TestProject.tmpdir("ttsc-failed-capture-store-");
  const absent = path.join(project.root, "node_modules", "typed", "index.d.ts");
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    compile: async () => {
      const result = project.compiled();
      return {
        ...result,
        graph: {
          ...result.graph!,
          candidates: { "src/a.ts": [absent] },
          inputObservations: {
            ...result.graph!.inputObservations,
            [absent]: { fileExists: false },
          },
        },
      };
    },
    pause: async () => {
      ++waits;
      await new Promise((resolve) => setImmediate(resolve));
    },
    // Each folder of the capture is resolved once it has been created.
    realpath: (location) => {
      const physical = DEFAULT_FILESYSTEM_OPERATIONS.realpath(location);
      if (
        path.basename(physical).startsWith("ttsc-unplugin-") &&
        physical !== project.root
      )
        folders.add(physical);
      return physical;
    },
    watch: () => {
      const watch = {};
      open.add(watch);
      most = Math.max(most, open.size);
      return { close: () => void open.delete(watch) };
    },
  };
  const capture = (props: Stage) =>
    captureTransformGeneration({
      aliasPaths: {},
      compilerEnvironment: resolveCompilerEnvironment(),
      compilerOptions: {},
      currentFile: project.file("a.ts"),
      currentSource: project.read("a.ts"),
      projectRoot: project.root,
      retainNotifications: true,
      retainProjectMembership: true,
      session: store,
      trackProjectMembership: true,
      tsconfig: path.join(project.root, "tsconfig.json"),
      ...props,
      filesystem: { ...filesystem, ...props.filesystem },
    });
  const kept = () => [...folders].filter((folder) => fs.existsSync(folder));
  const locks = () =>
    fs.readdirSync(store).filter((name) => name.includes(".lock"));
  try {
    if (stage.filesystem?.buildEnvironments !== undefined) {
      // The readings are asked only for a plugin that is built from source.
      const compile = filesystem.compile!;
      stage.filesystem.compile = async (...props) =>
        ({
          ...(await compile(...props)),
          pluginSources: { [project.root]: "digest" },
        }) as Awaited<ReturnType<typeof compile>>;
    }
    await assert.rejects(capture(stage), (error) => error === failure);
    assert.ok(holds(most), `${most} watches were open at the failure`);
    assert.equal(folders.size, 2, "one for the compile, one for the clock");
    assert.deepEqual(kept(), [], "both are gone");
    assert.equal(open.size, 0, "every watch is closed");
    assert.deepEqual(locks(), [], "the next worker can take the lock");

    folders.clear();
    const generation = await capture({});
    try {
      assert.equal(waits, 0, "nobody holds what the next capture needs");
      assert.equal(generation.authority, GenerationAuthority.REUSABLE);
      assert.ok(open.size > 1, "a generation keeps its watches");
      assert.equal(kept().length, 1, "and the folder of its clock");
      assert.deepEqual(locks(), []);
    } finally {
      disposeCachedTransform(generation);
    }
    assert.equal(open.size, 0, "until it is disposed of");
    assert.deepEqual(kept(), []);
  } finally {
    project.release();
  }
}
