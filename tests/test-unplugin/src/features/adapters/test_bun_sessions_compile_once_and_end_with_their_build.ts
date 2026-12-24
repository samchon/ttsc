import assert from "node:assert/strict";

import type { BunLikeBuild } from "../../../../../packages/unplugin/src/core/bun/BunLikeBuild";
import { createBunPlugin } from "../../../../../packages/unplugin/src/core/bun/createBunPlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies how many compiles a Bun build and a Bun runtime cost, and what each
 * returns for a delivered, an unchanged and a failed module.
 *
 * Bun tells the two apart only by the hooks it supplies. A runtime taken for a
 * build proves the whole project again for each imported module, and a build
 * whose start is missed serves the texts of the build before it.
 *
 * 1. Load modules of one build, then of a second one and of another setup, which
 *    share its compile until an edit (samchon/ttsc#2568).
 * 2. Load modules of one runtime while another module changes on disk.
 * 3. Return a text the compile left unchanged, end a compile in diagnostics, and
 *    repair the module: the next build compiles, a runtime keeps its verdict.
 *
 * @evidence contracts/testing.md#behavioral-verification The plugin's own setup and load hooks run whole over a real project and cache; only the compile and the cache's creation are supplied.
 * @evidence contracts/testing.md#independent-expectations Compile counts follow Bun's documented build boundaries, and texts are the literal marker and the text on disk.
 * @evidence contracts/testing.md#distinguishing-cases A build with start and end hooks contrasts with a runtime without them, for changed, unchanged and failed output.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No process runs and no native watch opens.
 */
export async function test_bun_sessions_compile_once_and_end_with_their_build(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const runtime of [false, true]) {
    const project = createSuppliedCompilerProject();
    try {
      project.write("c.ts", "export const c = 1;\n");
      const { end, holds, load, start } = setup(project, runtime);
      await start();
      const text = (name: string) => `/* compiled */ ${project.read(name)}`;
      assert.equal(await load("a.ts"), text("a.ts"));
      // One session proves the project once, and each module its own text.
      project.write("c.ts", "export const c = 22;\n");
      assert.equal(await load("b.ts"), text("b.ts"));
      assert.equal(project.asked().length, 1, "one compile for the session");
      assert.equal(await load("c.ts"), text("c.ts"));
      assert.equal(project.asked().length, 1, "a changed module is compiled");

      assert.equal(holds(), runtime ? 0 : 1, "a build holds the lease once");
      await end();
      await end();
      assert.equal(holds(), 0, "the build's end");
      await start();
      assert.equal(await load("a.ts"), text("a.ts"));
      assert.equal(project.asked().length, 0, "the next build");
      if (!runtime) {
        // Bun.build sets the plugin up again for each build.
        const other = setup(project, runtime);
        await other.start();
        assert.equal(await other.load("b.ts"), text("b.ts"));
        assert.equal(project.asked().length, 0, "a build of another setup");
        project.write("b.ts", "export const b = 22;\n");
        await other.end();
        await other.start();
        assert.equal(await other.load("b.ts"), text("b.ts"));
        assert.equal(project.asked().length, 1, "an edit between builds");
        await other.end();
        assert.equal(other.holds(), 0);
      }

      // A bundler keeps the next loader for a text without a change.
      project.answer = async () => {
        const result = project.compiled();
        for (const name of ["a.ts", "b.ts", "c.ts"])
          result.typescript[`src/${name}`] = project.read(name);
        return result;
      };
      project.write("a.ts", "export const a = 333;\n");
      await end();
      await start();
      assert.equal(
        await load("a.ts"),
        runtime ? "export const a = 333;\n" : undefined,
      );
      project.asked();

      project.answer = async () => ({
        ...project.compiled(),
        type: "failure" as const,
        diagnostics: [
          {
            category: "error" as const,
            code: 2322,
            file: project.file("a.ts"),
            messageText: "supplied diagnostic",
          },
        ],
      });
      project.write("a.ts", "export const a = 'broken';\n");
      await end();
      await start();
      for (const name of ["a.ts", "b.ts"])
        if (name === "a.ts" || !runtime)
          await assert.rejects(load(name), /supplied diagnostic/, name);
      assert.equal(project.asked().length, 1, "modules share the verdict");

      project.answer = async () => project.compiled();
      project.write("a.ts", "export const a = 'repaired';\n");
      await end();
      await start();
      // A runtime is one pass, so its verdict lasts until it restarts.
      if (runtime)
        await assert.rejects(load("a.ts"), /supplied diagnostic/, "a repair");
      else assert.equal(await load("a.ts"), text("a.ts"));
      assert.equal(project.asked().length, runtime ? 0 : 1, "after a repair");
    } catch (cause) {
      ledger.add(new Error(runtime ? "a runtime" : "a build", { cause }));
    } finally {
      project.release();
    }
  }
  ledger.throwIfFailed("a Bun session compiled or answered wrongly");
}

/** Set the plugin up as Bun does, with the hooks only its bundler supplies. */
function setup(
  project: ReturnType<typeof createSuppliedCompilerProject>,
  runtime: boolean,
) {
  const hooks: Record<"end" | "start", () => unknown> = {
    end: () => undefined,
    start: () => undefined,
  };
  let loader: Parameters<BunLikeBuild["onLoad"]>[1] | undefined;
  let holds = 0;
  void createBunPlugin(
    { project: `${project.root}/tsconfig.json` },
    () => {
      assert.ok(runtime, "a build takes the shared cache");
      return project.cache;
    },
    (options) => {
      assert.ok(!runtime, "a runtime session keeps a cache of its own");
      assert.equal(options.project, `${project.root}/tsconfig.json`);
      return {
        cache: project.cache,
        lease: {
          acquire: () => void (holds += 1),
          release: () => void (holds -= 1),
        },
      };
    },
  ).setup({
    onLoad: (_options, callback) => {
      loader = callback;
    },
    ...(runtime
      ? {}
      : {
          onEnd: (callback: () => unknown) => {
            hooks.end = callback;
          },
          onStart: (callback: () => unknown) => {
            hooks.start = callback;
          },
        }),
  });
  return {
    end: async () => void (await hooks.end()),
    /** How often the setup holds the shared lease now. */
    holds: () => holds,
    load: async (name: string): Promise<string | undefined> => {
      const result = await loader!({ path: project.file(name) });
      if (result !== undefined) assert.equal(result.loader, "ts");
      return result?.contents;
    },
    start: async () => void (await hooks.start()),
  };
}
