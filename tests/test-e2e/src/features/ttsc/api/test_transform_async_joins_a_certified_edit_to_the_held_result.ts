import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { ResidentTransformServeHosts } from "../../../../../../packages/ttsc/lib/compiler/internal/ResidentTransformServeHosts.js";
import { TtscCompiler } from "../../../../../../packages/ttsc/lib/index.js";

/**
 * Verifies `transformAsync` sends a certified edit to the resident transform
 * host, which updates its Program by the edited file and answers with only what
 * differs, and that the joined result equals a one-shot transform.
 *
 * A bundler that names the result it holds and the files changed since saves
 * the host a whole-project rebuild and the transfer of every unchanged module
 * (samchon/ttsc#2162, samchon/ttsc#2164). The joined result must still be the
 * whole answer.
 *
 * 1. Transform once, then replace the held result's unchanged module with a
 *    getter, as a bundler's spill does.
 * 2. Edit one file, transform with a complete certificate, and require the edited
 *    text, the carried getter, a one-shot-equal result and no further Program
 *    load.
 * 3. Edit again with an invalidating certificate, and require one more Program
 *    load and a one-shot-equal result.
 *
 * @evidence contracts/testing.md#behavioral-verification The built worker API runs the real utility host with the paths plugin. Native tracing counts the resident host's Program loads and their origin; the synchronous `transform` supplies the one-shot result from its own process.
 * @evidence contracts/testing.md#independent-expectations The edited constant fixes the expected text. The one-shot command transforms the same files without a resident host.
 * @evidence contracts/testing.md#distinguishing-cases The certified edit carries the held getter and loads no Program; the invalidating edit loads one.
 * @evidence contracts/testing.md#execution-ownership runNativePluginBoundary runs this export on the linux-x64-typescript-7.1 cell. The case calls the built worker API over a fixture managed by TestProject, releases its lease and retires the resident hosts.
 * @evidence contracts/e2e.md#necessary-boundary The Go black-box test drives transform-serve directly; only this boundary covers the worker channel, the main-thread join and the public reuse request.
 * @evidence contracts/e2e.md#shared-execution The calls reuse one project, one native host, and the shared Go and native artifact caches.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Separate fixture and trace roots keep the calls independent of prior cases. Only one file changes between calls.
 * @evidence contracts/e2e.md#preserved-coverage The transform keeps the path alias rewrite of an import.
 */
export async function test_transform_async_joins_a_certified_edit_to_the_held_result(): Promise<void> {
  const require = createRequire(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "edited.ts": "export const edited = 1;\n",
      "kept.ts":
        'import { edited } from "@local/edited";\nexport const kept = edited;\n',
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          module: "esnext",
          outDir: "dist",
          paths: { "@local/*": ["./*"] },
          types: [],
        },
        files: ["edited.ts", "kept.ts"],
      }),
    }),
  );
  const trace = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-certified-edit-trace-"),
  );
  const compiler = new TtscCompiler({
    cwd: root,
    binary: TestProject.resolveTsgoBinary(),
    cacheDir: TestProject.sharedPluginCache(),
    env: { TTSC_E2E_TRACE: trace, GOCACHE: TestProject.sharedGoBuildCache() },
    plugins: [{ transform: require.resolve("@ttsc/paths") }],
  });
  const created = (): number =>
    fs
      .readdirSync(trace)
      .filter((name) => name.endsWith(".jsonl"))
      .flatMap((name) =>
        fs.readFileSync(path.join(trace, name), "utf8").trim().split("\n"),
      )
      .map(
        (line) =>
          JSON.parse(line) as {
            argv: string[];
            event: string;
            cwd: string;
            data?: { origin?: string };
          },
      )
      .filter(
        ({ argv, cwd, data, event }) =>
          cwd === root &&
          argv[1] === "transform-serve" &&
          event === "program-load-outcome" &&
          data?.origin === "driver-create",
      ).length;
  const owner = {};
  const edited = path.join(root, "edited.ts");
  const oneShot = (): unknown => {
    const result = compiler.transform();
    assert.equal(result.type, "success", JSON.stringify(result));
    return { typescript: result.typescript, sourceMaps: result.sourceMaps };
  };
  const whole = (
    result: Awaited<ReturnType<TtscCompiler["transformAsync"]>>,
  ) => {
    assert.equal(result.type, "success", JSON.stringify(result));
    return {
      typescript: { ...result.typescript },
      sourceMaps:
        result.sourceMaps === undefined ? undefined : { ...result.sourceMaps },
    };
  };
  try {
    const first = await compiler.transformAsync({
      previous: { type: "success", typescript: {} },
      invalidate: true,
      lease: owner,
    });
    assert.equal(first.type, "success", JSON.stringify(first));
    assert.match(first.typescript["kept.ts"]!, /from ["']\.\/edited\.js["']/);
    assert.equal(created(), 1);
    const keptText = first.typescript["kept.ts"]!;
    const carried = (): string => keptText;
    Object.defineProperty(first.typescript, "kept.ts", {
      configurable: true,
      enumerable: true,
      get: carried,
    });

    fs.writeFileSync(edited, "export const edited = 2;\n");
    const second = await compiler.transformAsync({
      previous: first,
      changed: [edited],
      complete: true,
      lease: owner,
    });
    assert.equal(second.type, "success", JSON.stringify(second));
    assert.match(second.typescript["edited.ts"]!, /edited = 2/);
    assert.equal(
      Object.getOwnPropertyDescriptor(second.typescript, "kept.ts")?.get,
      carried,
    );
    assert.equal(created(), 1);
    assert.deepEqual(whole(second), oneShot());

    fs.writeFileSync(edited, "export const edited = 3;\n");
    const third = await compiler.transformAsync({
      previous: second,
      invalidate: true,
      lease: owner,
    });
    assert.match(
      third.type === "success" ? third.typescript["edited.ts"]! : "",
      /edited = 3/,
    );
    assert.equal(created(), 2);
    assert.deepEqual(whole(third), oneShot());
  } finally {
    TtscCompiler.release(owner);
    ResidentTransformServeHosts.dispose();
  }
}
