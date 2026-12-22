import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { refreshProjectRecordFiles } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { SHARED_BUILD_TRANSFORM_CACHES } from "../../../../../packages/unplugin/src/core/transform/cache/SHARED_BUILD_TRANSFORM_CACHES";
import { shareTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/session/shareTtscTransformCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createGraphProject } from "../../internal/transform-project-cache/createGraphProject";

/**
 * Verifies that webpack and Rspack restore from their persistent cache every
 * module that an edit between two builds does not reach (samchon/ttsc#2855).
 *
 * The proof of a build start knows only that the project moved. Told by it, the
 * host ran every module for the edit of one type.
 *
 * 1. Build once, and again on an unchanged project.
 * 2. Edit a type, a module and a global while nothing runs, and add a module.
 *    Build after each step, once with a watching session.
 * 3. Take away the note of which projects the host uses. Let a second session
 *    build the first of two changes while the host is off.
 * 4. Let the compile fail, and repair it.
 * 5. Build with a cache that ends with the process.
 *
 * @evidence contracts/testing.md#behavioral-verification The plugin's hooks run whole, and the host keeps a module while the bytes of its dependencies hold, as a snapshot does.
 * @evidence contracts/testing.md#independent-expectations Which modules import the edited file follows from the sources, and every served output is compared with a compile of the present files.
 * @evidence contracts/testing.md#distinguishing-cases An edit that reaches some modules, one, all or a new one, a host whose use is unknown, a failed compile and a cache that does not persist.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The compiler is supplied, each start stands for one process, and none is started.
 */
export async function test_an_edit_between_builds_runs_only_the_modules_it_reaches(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const framework of ["webpack", "rspack"] as const) {
    const project = createGraphProject();
    const tool = hostToolDirectory(project.root);
    const record = projectRecordFile(tool, project.tsconfig);
    const notes = (): string[] =>
      fs
        .readdirSync(path.dirname(record))
        .filter((name) => name.endsWith(".host"))
        .map((name) => path.join(path.dirname(record), name));
    const host = createPersistentHost(framework, project);
    const expectRuns = async (
      label: string,
      runs: readonly string[],
      watches = false,
    ): Promise<void> => {
      const built = await host.start(watches);
      assert.deepEqual(
        { compiles: built.compiles, runs: built.runs },
        { compiles: runs.length === 0 ? 0 : 1, runs },
        `${framework}, ${label}`,
      );
      for (const name of project.modules())
        assert.equal(
          host.served(name),
          project.output(name),
          `${framework}, ${label}: ${name} is fresh`,
        );
    };
    try {
      await expectRuns("the first build", project.modules());
      assert.equal(notes().length, 1, "the host's projects are noted");
      await expectRuns("nothing changed", []);

      project.write("types.ts", "export type T = 1 | 2;\n");
      await expectRuns("an edited type", ["a.ts", "b.ts"]);
      const late = fs.statSync(
        projectSignals.ofModule(record, project.file("a.ts")),
      ).mtimeMs;
      assert.ok(late < host.began(), "the signal moved before the build began");
      await expectRuns("nothing changed since", []);

      project.write("types.ts", "export type T = 1 | 2 | 3;\n");
      const signal = projectSignals.ofProject(record);
      const before = fs.readFileSync(signal, "utf8");
      refreshProjectRecordFiles(
        tool,
        undefined,
        undefined,
        undefined,
        false,
        new Set([record]),
      );
      assert.equal(
        fs.readFileSync(signal, "utf8"),
        before,
        "a start proves no record twice",
      );
      await expectRuns("a watching session", ["a.ts", "b.ts"], true);
      await expectRuns("a watching session, unchanged", [], true);

      project.write("leaf.ts", "export const leaf = 22;\n");
      await expectRuns("an edited module", ["leaf.ts"]);
      project.write("new.ts", "export const added = 1;\n");
      await expectRuns("a new module", ["new.ts"]);
      project.write("env.d.ts", "declare const env: 1;\n");
      await expectRuns("a new global", project.modules());

      // Without the note, only the proof of the start is left.
      for (const file of notes()) fs.unlinkSync(file);
      project.write("types.ts", "export type T = 1;\n");
      await expectRuns("a host whose projects are unknown", project.modules());
      project.write("types.ts", "export type T = 1 | 4;\n");
      await expectRuns("and known again", ["a.ts", "b.ts"]);

      // Another session of the project builds while this host is off, so the
      // record states the first change before this host has heard of it.
      const other = createPersistentHost(framework, project);
      try {
        await other.start(false);
        await expectRuns("beside another session", []);
        project.write("types.ts", "export type T = 1 | 6;\n");
        await other.start(false);
        project.write("leaf.ts", "export const leaf = 23;\n");
        await expectRuns("two changes, one built elsewhere", [
          "a.ts",
          "b.ts",
          "leaf.ts",
        ]);
        await other.start(false);
        await expectRuns("both built elsewhere", []);
      } finally {
        other.close();
      }

      project.write("types.ts", "export type T = 1 | 5;\n");
      project.answerWith(async () => ({
        error: new Error("supplied failure"),
        type: "exception",
      }));
      await assert.rejects(host.start(false), /supplied failure/);
      project.asked();
      project.answerWith();
      await expectRuns("a repaired compile", project.modules());
    } catch (cause) {
      ledger.add(new Error(framework, { cause }));
    } finally {
      host.close();
      project.release();
    }
  }
  await ledger.rowAsync("a cache in memory", assertPassingCache);
  ledger.throwIfFailed("a host ran other modules than the edit reaches");
}

/** A cache that ends with its process leaves no module for the next start. */
async function assertPassingCache(): Promise<void> {
  const project = createGraphProject();
  const host = createPersistentHost("webpack", project, "memory");
  try {
    await host.start(false);
    const records = path.dirname(
      projectRecordFile(hostToolDirectory(project.root), project.tsconfig),
    );
    assert.deepEqual(
      fs.readdirSync(records).filter((name) => name.endsWith(".host")),
      [],
    );
  } finally {
    host.close();
    project.release();
  }
}

/**
 * A webpack or Rspack whose cache outlives its processes. A build decides about
 * every module after the `run` hook, by the bytes of the files the module named
 * when it last ran.
 */
function createPersistentHost(
  framework: "rspack" | "webpack",
  project: ReturnType<typeof createGraphProject>,
  type: string = framework === "webpack" ? "filesystem" : "persistent",
) {
  const options = { project: project.tsconfig };
  const key = JSON.stringify(resolveOptions(options));
  const store = TestProject.tmpdir("ttsc-unplugin-persistent-host-");
  const snapshots = new Map<string, Map<string, string | undefined>>();
  const served = new Map<string, string>();
  let began = 0;
  return {
    /** When the last build began. */
    began: () => began,
    close: () => void SHARED_BUILD_TRANSFORM_CACHES.delete(key),
    served: (name: string) => served.get(name),
    /** One process that builds once. */
    start: async (watchMode: boolean) => {
      SHARED_BUILD_TRANSFORM_CACHES.delete(key);
      const raw = createTtscPluginOptions(options, { framework } as never, {
        createCache: () => {
          const { cache } = project.worker(store);
          shareTtscTransformCache(cache, undefined);
          return cache;
        },
        createServeInputs: () => ({}) as never,
        cwd: () => project.root,
        environment: {},
        farmFallback: () => undefined,
        openBridge: (root, _operations, _polling, announce, kind) =>
          openHostWatchBridge(
            root,
            {
              caseSensitive: () => true,
              later: () => ({ cancel: () => undefined }),
              poll: () => ({ close: () => undefined }),
              watch: () => ({ close: () => undefined }),
            },
            false,
            announce,
            kind,
          ),
      });
      const hooks: Record<string, (value?: unknown) => unknown> = {};
      const tap = (name: string) => {
        const register = (_plugin: string, callback: () => unknown) => {
          hooks[name] = callback;
        };
        return { tap: register, tapPromise: register };
      };
      began = Date.now();
      const compiler = {
        fsStartTime: began,
        hooks: {
          done: tap("done"),
          invalid: tap("invalid"),
          run: tap("run"),
          shutdown: tap("shutdown"),
          watchClose: tap("watchClose"),
          watchRun: tap("watchRun"),
        },
        options: { cache: { type }, module: { rules: [] } },
        watching: watchMode ? { startTime: began, watchOptions: {} } : undefined,
        watchMode,
      };
      call(raw[framework], undefined, compiler);
      try {
        await hooks[watchMode ? "watchRun" : "run"]!();
        const stale = project
          .modules()
          .filter((name) =>
            [
              ...(snapshots.get(name) ?? [
                [project.file(name), undefined] as const,
              ]),
            ].some(([file, state]) => read(file) !== state),
          );
        const native = { compiler, framework };
        await call(raw.buildStart, { getNativeBuildContext: () => native });
        for (const name of stale) {
          const source = project.read(name);
          const files = new Set<string>();
          const loaderContext = {
            addDependency: (file: string) => void files.add(file),
          };
          const { code } = (await call(
            raw.transform,
            { getNativeBuildContext: () => ({ ...native, loaderContext }) },
            source,
            project.file(name),
          )) as { code: string };
          served.set(name, code);
          snapshots.set(
            name,
            new Map([
              [project.file(name), source],
              ...[...files].map((file) => [file, read(file)] as const),
            ]),
          );
        }
        hooks.done!({
          compilation: {
            fileDependencies: [...snapshots.values()].flatMap((snapshot) => [
              ...snapshot.keys(),
            ]),
          },
        });
        return { compiles: project.asked().length, runs: stale };
      } finally {
        if (watchMode) hooks.watchClose!();
        hooks.shutdown!();
      }
    },
  };
}

/** Call a hook on its host's context. */
function call(hook: unknown, self: unknown, ...values: unknown[]): unknown {
  assert.equal(typeof hook, "function");
  return (hook as (...values: unknown[]) => unknown).call(self, ...values);
}

function read(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
