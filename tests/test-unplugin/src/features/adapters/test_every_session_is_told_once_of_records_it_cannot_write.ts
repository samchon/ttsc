import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { firstInSession } from "../../../../../packages/unplugin/src/core/bridge/firstInSession";
import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { TtscProjectRecordUnwritableError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscProjectRecordUnwritableError";
import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies the user of every build and every watching session is told, once,
 * that the records of the project cannot be written.
 *
 * The process remembered what it had warned about. A second build of the same
 * project lost its cache without a word (samchon/ttsc#3956).
 *
 * 1. Raise topics in two sessions.
 * 2. Block the record folder of a Farm root. Configure one plugin twice, and run
 *    two builds of two modules with it.
 * 3. Configure another plugin of the same project, and let it watch over an
 *    update.
 *
 * @evidence contracts/testing.md#behavioral-verification The production hooks deliver from a supplied compiler, and the warnings of the process are collected.
 * @evidence contracts/testing.md#independent-expectations Each count is one per session and kind of warning, however many modules or passes the session has.
 * @evidence contracts/testing.md#distinguishing-cases A repeated configuration, a second module, a second build of one plugin, another plugin over the same generation, and a second pass of a watching session.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. It listens for the warnings of this process that name its own root, and no host or native watch opens.
 */
export async function test_every_session_is_told_once_of_records_it_cannot_write(): Promise<void> {
  const [first, second] = [{}, {}];
  assert.deepEqual(
    [
      firstInSession(first, "a"),
      firstInSession(first, "a"),
      firstInSession(first, "b"),
      firstInSession(second, "a"),
      firstInSession(first, "a"),
    ],
    [true, false, true, true, false],
  );

  const project = createSuppliedCompilerProject();
  // A file where `node_modules` belongs refuses the record folder.
  fs.writeFileSync(path.join(project.root, "node_modules"), "");
  const messages: string[] = [];
  const listen = (warning: Error & { code?: string }): void => {
    if (
      warning.code === "TTSC_PROJECT_RECORD_UNWRITABLE" &&
      warning.message.includes(project.root)
    )
      messages.push(warning.message);
  };
  /** The warnings since the last look, by what they are about. */
  const told = async () => {
    // A warning is emitted in the next turn of the process.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const seen = messages.splice(0);
    const cache = seen.filter((text) => text.includes("persistent cache"));
    return { cache: cache.length, record: seen.length - cache.length };
  };
  process.on("warning", listen);
  try {
    const building = openFarm(project, "production");
    building.configure();
    building.configure();
    assert.deepEqual(await told(), { cache: 1, record: 0 }, "configured twice");
    const ledger = new TestFailureLedger();
    for (const build of ["first", "second"]) {
      await building.start();
      for (const name of ["a.ts", "b.ts"]) {
        await ledger.rowAsync(`${build} build ${name}`, async () => {
          assert.equal(
            (await building.transform(name))?.code,
            `/* compiled */ ${project.read(name)}`,
          );
        });
      }
      const counts = await told();
      ledger.row(`${build} build warnings`, () => {
        assert.deepEqual(counts, { cache: 0, record: 1 }, `${build} build`);
      });
    }

    const watching = openFarm(project, "development");
    watching.configure();
    await watching.start();
    for (const pass of ["opening", "update"]) {
      if (pass === "update") watching.update();
      for (const name of ["a.ts", "b.ts"]) {
        await ledger.rowAsync(`watching ${pass} ${name}`, async () => {
          await assert.rejects(
            watching.transform(name),
            TtscProjectRecordUnwritableError,
            pass,
          );
        });
      }
    }
    const laterCounts = await told();
    ledger.row("a later plugin warnings", () => {
      assert.deepEqual(laterCounts, { cache: 1, record: 1 }, "a later plugin");
    });
    ledger.throwIfFailed("unwritable record warning session checks failed");
  } finally {
    process.off("warning", listen);
    project.release();
  }
}

/** One plugin of Farm, whose fallback storage refuses the root. */
function openFarm(
  project: ReturnType<typeof createSuppliedCompilerProject>,
  mode: "development" | "production",
) {
  const raw = createTtscPluginOptions(
    { project: path.join(project.root, "tsconfig.json") },
    { framework: "farm" } as never,
    {
      createCache: () => project.cache,
      createServeInputs: createViteServeInputWatch,
      cwd: () => project.root,
      environment: {},
      farmFallback: () => undefined,
      openBridge: (): HostWatchBridge => ({
        begin: () => 1,
        changed: () => undefined,
        close: async () => undefined,
        compiled: () => undefined,
        owes: () => false,
        register: () => undefined,
      }),
    },
  );
  const run = (hook: unknown, self: unknown, ...values: unknown[]): unknown =>
    (hook as (...values: unknown[]) => unknown).call(self, ...values);
  const farm = raw.farm as unknown as Record<string, unknown> & {
    updateModules: { executor(): void };
  };
  const config = { compilation: { mode }, root: project.root };
  const context = {
    addWatchFile: () => undefined,
    getNativeBuildContext: () => ({
      context: { addWatchFile: () => undefined },
      framework: "farm",
    }),
  };
  return {
    configure: () => {
      assert.deepEqual(run(farm.config, undefined, config), {
        compilation: { mode, persistentCache: false },
        root: project.root,
      });
      run(farm.configResolved, undefined, config);
    },
    start: async () => void (await run(raw.buildStart, context)),
    transform: (name: string) =>
      run(
        raw.transform,
        context,
        project.read(name),
        project.file(name),
      ) as Promise<{ code: string } | undefined>,
    update: () => farm.updateModules.executor(),
  };
}
