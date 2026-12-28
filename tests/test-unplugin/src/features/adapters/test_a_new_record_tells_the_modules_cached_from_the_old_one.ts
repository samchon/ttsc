import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/TtscProjectRecord";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { refreshProjectRecordFiles } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { registerProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/registerProjectRecord";
import { restoredModules } from "../../../../../packages/unplugin/src/core/bridge/restoredModules";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { createGraphProject } from "../../internal/transform-project-cache/createGraphProject";

/**
 * Verifies that a delivery which writes a new state over a project's record
 * tells the modules that a persistent cache holds from the old one
 * (samchon/ttsc#2669).
 *
 * The next build start only compares the disk with the record. Once the record
 * states the newer state, webpack would restore a stale module forever.
 *
 * 1. Deliver every module of a project to a host that keeps them, then edit a type
 *    and let a tool that names no module compile. Edit the type also between a
 *    build start's proof and the first compile.
 * 2. Compile an equal state, a state all modules were already told of, and one
 *    whose session has a bridge for the modules.
 * 3. Let a file declare a global, stop declaring it and change again. Then delete
 *    a file, and compile after each step. Restate the record without a config
 *    that only routed a restored module, before and after that config changed.
 *    Restate it without the list of its globals, with a signal that names no
 *    module, and with a matcher that throws. Assert which signals moved in each
 *    step.
 * 4. Let a start tell all modules, take the edit back and deliver one module from
 *    the kept generation. Assert that the record no longer counts them as told,
 *    that only a difference no start told lists the signals, and that a module
 *    deleted while nothing ran loses its signal without a listing
 *    (samchon/ttsc#2852). Delete the project's config, and assert that a start
 *    removes the record with every signal.
 *
 * @evidence contracts/testing.md#behavioral-verification Real deliveries write real records and signals, and the case compares the bytes a host's snapshot would.
 * @evidence contracts/testing.md#independent-expectations Which modules import the edited type follows from their sources.
 * @evidence contracts/testing.md#distinguishing-cases A change unheard by the start against one it heard, an equal state, a vanished input, and a bridge that owns the signals.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The compiler is supplied, each compile cache stands for one process, and none is started.
 */
export async function test_a_new_record_tells_the_modules_cached_from_the_old_one(): Promise<void> {
  const project = createGraphProject();
  const toolDirectory = hostToolDirectory(project.root);
  const record = projectRecordFile(toolDirectory, project.tsconfig);
  const modules = project.modules();
  const deliver = async (
    names: readonly string[],
    host: {
      /** The cache of a process that already ran, or a new process. */
      cache?: ReturnType<typeof project.worker>["cache"];
      namesModules?: false;
      signalsModules?: true;
    } = {},
  ): Promise<void> => {
    const cache =
      host.cache ??
      project.worker(TestProject.tmpdir("ttsc-unplugin-record-writer-")).cache;
    for (const name of names) {
      const file = project.file(name);
      await transformTtsc(
        file,
        project.read(name),
        resolveOptions({ project: project.tsconfig }),
        undefined,
        cache,
        {
          project: {
            register: (registration) =>
              void registerProjectRecord({
                addWatchFile: () => undefined,
                registration,
                ...(host.namesModules === false
                  ? {}
                  : {
                      module: {
                        file,
                        watchModule: () => undefined,
                        watchProject: () => undefined,
                      },
                    }),
              }),
            ...(host.signalsModules === true ? { signalsModules: true } : {}),
            toolDirectory,
          },
          watching: false,
        },
      );
    }
  };
  const prove = (): void =>
    refreshProjectRecordFiles(
      toolDirectory,
      undefined,
      undefined,
      captureCompilerArguments(resolveCompilerEnvironment()).identity,
    );
  const signals = (): Map<string, string> =>
    new Map(
      ["project", ...modules].map((name) => [
        name,
        fs.readFileSync(
          name === "project"
            ? projectSignals.ofProject(record)
            : projectSignals.ofModule(record, project.file(name)),
          "utf8",
        ),
      ]),
    );
  // The signal of a module that no record names. Only a listing finds it, and
  // removes it, since the module does not exist.
  const stray = projectSignals.ofModule(record, project.file("stray.ts"));
  let listed = false;
  const moved = async (step: () => unknown): Promise<string[]> => {
    const before = signals();
    projectSignals.ensure(stray, project.file("stray.ts"));
    await step();
    listed = !fs.existsSync(stray);
    return [...signals()]
      .filter(([name, text]) => before.get(name) !== text)
      .map(([name]) => name);
  };

  try {
    await deliver(modules);
    assert.deepEqual(await moved(prove), [], "an unchanged project");
    assert.equal(listed, false, "nor is it listed");

    project.write("types.ts", "export type T = 1 | 2;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"], { namesModules: false })),
      ["a.ts", "b.ts"],
      "another tool wrote the record",
    );
    assert.equal(listed, true, "a difference that no start told");
    assert.deepEqual(await moved(prove), [], "the start finds nothing moved");

    project.write("types.ts", "export type T = 1 | 2 | 3;\n");
    project.write("leaf.ts", "export const leaf = 22;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"])),
      ["a.ts", "b.ts"],
      "an edit after the start's proof",
    );
    assert.deepEqual(
      await moved(() => deliver(modules)),
      [],
      "another process with the same state",
    );
    assert.equal(listed, false, "an equal state");

    project.write("types.ts", "export type T = 1;\n");
    assert.deepEqual(await moved(prove), ["project"], "the start hears it");
    assert.equal(listed, false, "one signal tells every module");
    assert.deepEqual(
      await moved(() => deliver(modules)),
      [],
      "every module was told by the start",
    );
    assert.equal(listed, false, "a state the start told of");

    project.write("types.ts", "export type T = 1 | 4;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"])),
      ["a.ts", "b.ts"],
      "the start's signal covers no later change",
    );

    project.write("types.ts", "export type T = 1 | 5;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"], { signalsModules: true })),
      [],
      "a bridge moves them itself",
    );

    // No import leads to a global, before or after the file declares it.
    project.write("env.d.ts", "declare const env: 1;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"])),
      modules,
      "a file that declares a global",
    );
    project.write("env.d.ts", "export {};\ndeclare const env: 1;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"])),
      modules,
      "a file that declares it no more",
    );
    project.write("env.d.ts", "export {};\ndeclare const env: 2;\n");
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"])),
      [],
      "a file that no module uses",
    );

    // The new graph no longer names the file, so it cannot say whom it reached.
    fs.unlinkSync(project.file("loose.ts"));
    assert.deepEqual(
      await moved(() => deliver(["leaf.ts"])),
      modules,
      "a vanished input",
    );

    // A config that only routed `b.ts`, which the present build restored.
    const config = path.join(project.root, "routing.json");
    fs.writeFileSync(config, "{}");
    const without = readProjectRecordFile(record)!;
    const routing: TtscProjectRecord = {
      ...without,
      inputs: {
        ...without.inputs,
        [config]: {
          identity: config,
          missing: false,
          state: { codec: "host", hash: hostInputStateHash(config)! },
        },
      },
      routed: [config],
    };
    const tell = (previous: TtscProjectRecord, next: TtscProjectRecord) =>
      moved(() => restoredModules.tell(record, previous, next, () => true));
    const kept = restoredModules.inherit(routing, without);
    assert.deepEqual(kept, routing, "a config that holds stays");
    assert.deepEqual(await tell(routing, kept), []);
    assert.deepEqual(await tell(without, routing), [], "a config that is new");
    assert.equal(listed, false, "a config that reaches no cached module");
    fs.writeFileSync(config, '{"files":[]}');
    const left = restoredModules.inherit(routing, without);
    assert.deepEqual(left, without, "a config that changed goes");
    assert.deepEqual(await tell(routing, left), modules);

    // An older version of the adapter kept no list of the globals.
    const { globals, ...unlisted } = without;
    assert.deepEqual(globals, []);
    const others = Object.fromEntries(Object.entries(without.inputs).slice(1));
    const added = (previous: TtscProjectRecord, affected = () => false) =>
      moved(() => restoredModules.tell(record, previous, without, affected));
    // A signal that names no module may be any module's.
    const unnamed = projectSignals.ofModule(record, project.file("unnamed.ts"));
    projectSignals.ensure(unnamed, "");
    const token = fs.readFileSync(unnamed, "utf8");
    assert.deepEqual(await added({ ...without, inputs: others }), []);
    assert.notEqual(fs.readFileSync(unnamed, "utf8"), token);
    projectSignals.discard(unnamed);
    assert.deepEqual(await added({ ...unlisted, inputs: others }), modules);
    assert.deepEqual(
      await added({ ...without, inputs: others }, () => {
        throw new Error("the generation is gone");
      }),
      modules,
      "a matcher that cannot answer",
    );

    const environment = {
      ...without,
      environmentInputs: { MODE: "0".repeat(64) },
    };
    assert.deepEqual(await tell(without, environment), modules);
    assert.deepEqual(await tell({ ...without, told: true }, environment), []);

    // An edit that is taken back leaves the generation valid. Its next delivery
    // writes no new state, and a cache holds that module from the present one.
    const { cache } = project.worker(
      TestProject.tmpdir("ttsc-unplugin-record-writer-"),
    );
    await deliver(modules, { cache });
    project.write("types.ts", "export type T = 1 | 6;\n");
    prove();
    assert.equal(readProjectRecordFile(record)?.told, true, "told by a start");
    project.write("types.ts", "export type T = 1 | 5;\n");
    project.asked();
    await deliver(["a.ts"], { cache });
    assert.equal(project.asked().length, 0, "nothing is compiled for it");
    assert.equal(readProjectRecordFile(record)?.told, undefined, "delivered");

    // The older record names a module that is gone, so nothing is listed for it.
    const gone = projectSignals.ofModule(record, project.file("gone.ts"));
    projectSignals.ensure(stray, project.file("stray.ts"));
    fs.unlinkSync(project.file("gone.ts"));
    prove();
    assert.equal(fs.existsSync(gone), true, "a start looks up no module");
    await deliver(["leaf.ts"]);
    assert.equal(fs.existsSync(gone), false, "a deleted module");
    assert.equal(fs.existsSync(stray), true, "by its name");

    fs.unlinkSync(project.tsconfig);
    prove();
    assert.deepEqual(
      fs.readdirSync(path.dirname(record)),
      [],
      "a project that is gone leaves neither record nor signal",
    );
  } finally {
    project.release();
  }
}
