import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createPluginIn } from "../../internal/createPluginIn";
import { createSignalProject } from "../../internal/createSignalProject";
import { refusesWrites } from "../../internal/refusesWrites";
import { loadNext } from "../internal/adapter-next/loadNext";

/**
 * Verifies a host whose cache could restore stale modules does not start over a
 * stale record that refuses to move, and that any other host does.
 *
 * The record is the only thing that tells such a cache of an edit made while
 * nothing ran. If it cannot move, for example because a build as root wrote it,
 * the cache serves the modules from before the edit.
 *
 * 1. Record two projects, edit an input of both and make the first record refuse a
 *    write.
 * 2. Start webpack, Rspack and Farm with each of their caches, and assert that the
 *    start fails exactly where a module could be restored, and that the second
 *    record moved.
 * 3. Load the Next.js config, which `next start` does as well: assert that it
 *    loads and that the options of its Turbopack rules differ at each start,
 *    and that they are the caller's own once the record can move.
 * 4. Deliver twice in a one-shot Turbopack worker, which knows nothing of the
 *    cache before it: assert one warning, and none once the record can move.
 *
 * @evidence contracts/testing.md#behavioral-verification The plugin's own start and the config wrapper run over real records, and the refusal, the other record's signal and the rule's options are observed.
 * @evidence contracts/testing.md#independent-expectations The caches are named as each host documents them: `filesystem` in webpack, `persistent` in Rspack 2 and below `experiments` in Rspack 1, `persistentCache` in Farm. Turbopack keys a module by its rule's options.
 * @evidence contracts/testing.md#distinguishing-cases A persistent cache, one in memory at the first and at a later pass, and no cache differ in what they can restore. A second record tells a stopped start from one that gave up at the first refusal.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary records and host doubles; no bundler starts.
 */
export async function test_a_start_that_cannot_invalidate_restores_nothing(): Promise<void> {
  const project = createSignalProject();
  const tool = hostToolDirectory(project.root);
  const write = (name: string): string => {
    const tsconfig = path.join(project.root, name);
    fs.writeFileSync(tsconfig, "{}");
    const file = projectRecordFile(tool, tsconfig);
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: Object.fromEntries(
        project.compile().inputs.map(({ evidence, file }) => [file, evidence!]),
      ),
      membership: null,
      root: project.root,
      signal: 0,
      tsconfig,
    });
    return file;
  };
  /** Both records state what an edit has left since. */
  const stale = () => {
    const files = [write("tsconfig.json"), write("tsconfig.other.json")];
    project.edit("types.d.ts");
    return files as [string, string];
  };
  const signal = (file: string) => readProjectRecordFile(file)?.signal;

  const compiler = (
    framework: "rspack" | "webpack",
    options: Record<string, unknown>,
  ) => {
    const compiler = { options } as never;
    const plugin = createPluginIn(
      project.root,
      undefined,
      framework === "webpack"
        ? { framework, webpack: { compiler } }
        : { framework, rspack: { compiler } },
    );
    return async () =>
      plugin.buildStart!.call({
        getNativeBuildContext: () => ({ compiler, framework }),
      } as never);
  };
  const farm = (compilation: Record<string, unknown>) => {
    const plugin = createPluginIn(project.root, undefined, {
      framework: "farm",
    });
    (plugin.farm!.configResolved as (config: unknown) => void)({
      compilation,
      root: project.root,
    });
    return async () =>
      plugin.buildStart!.call({
        getNativeBuildContext: () => ({ context: {}, framework: "farm" }),
      } as never);
  };

  const ledger = new TestFailureLedger();
  const refusal = /cannot invalidate project record before cache restoration/;
  // What each pass of one host does: true if the start is refused.
  for (const [name, host, passes] of [
    [
      "webpack with a filesystem cache",
      () => compiler("webpack", { cache: { type: "filesystem" } }),
      [true],
    ],
    [
      "Rspack 2 with a persistent cache",
      () => compiler("rspack", { cache: { type: "persistent" } }),
      [true],
    ],
    [
      "Rspack 1 with a persistent cache",
      () =>
        compiler("rspack", {
          cache: true,
          experiments: { cache: { type: "persistent" } },
        }),
      [true],
    ],
    [
      "webpack with a cache in memory",
      () => compiler("webpack", { cache: { type: "memory" } }),
      [false, true],
    ],
    [
      "webpack without a cache",
      () => compiler("webpack", { cache: false }),
      [false, false],
    ],
    ["Farm", () => farm({}), [true]],
    [
      "Farm without its persistent cache",
      () => farm({ persistentCache: false }),
      [false],
    ],
  ] as const) {
    const [refused, other] = stale();
    const start = host();
    let ran = true;
    for (const [pass, stops] of passes.entries()) {
      if (!ran) break;
      let failure: unknown;
      ran = await refusesWritesDuring(refused, async () => {
        await start().catch((error: unknown) => void (failure = error));
      });
      if (!ran) break;
      ledger.row(`${name}, pass ${pass + 1}`, () => {
        assert.equal(
          refusal.test(String(failure)),
          stops,
          `${name} must ${stops ? "refuse" : "accept"} a stale record that cannot move: ${String(failure)}`,
        );
        assert.equal(signal(refused), 0);
        assert.notEqual(signal(other), 0, "the other record moved");
      });
    }
  }

  // 3. Next.js.
  const next = await loadNext({ cwd: () => project.root });
  const options = { project: "tsconfig.json" };
  const ruleOptions = (): unknown => {
    const rule = next({}, options).turbopack?.rules?.["*.ts"] as {
      loaders: { options: unknown }[];
    };
    return rule.loaders[0]!.options;
  };
  const [refused, other] = stale();
  refusesWrites([refused], () =>
    ledger.row("Next.js", () => {
      const first = ruleOptions();
      const second = ruleOptions();
      assert.notDeepEqual(
        first,
        options,
        "Turbopack must not restore modules of a record that cannot move",
      );
      assert.notDeepEqual(first, second, "and not at the next start either");
      assert.notEqual(signal(other), 0);
    }),
  );
  ledger.row("Next.js over a record that moves", () =>
    assert.deepEqual(ruleOptions(), options),
  );

  // 4. A one-shot Turbopack worker, whose rule no wrapper may have written.
  const warnings: string[] = [];
  const listen = (warning: Error & { code?: string }) => {
    if (warning.code === "TTSC_PROJECT_RECORD_UNWRITABLE")
      warnings.push(warning.message);
  };
  /** The warnings of one worker's first two deliveries. */
  const deliver = async (): Promise<string[]> => {
    warnings.length = 0;
    const worker = createTurbopackWatchState();
    for (let delivery = 0; delivery < 2; ++delivery)
      worker.prepare({
        canWatch: true,
        compilerArguments: captureCompilerArguments(
          resolveCompilerEnvironment(),
        ).identity,
        projectRoot: project.root,
        toolDirectory: tool,
        watching: false,
      });
    // Node tells a warning in a later turn.
    await new Promise((resolve) => setImmediate(resolve));
    return [...warnings];
  };
  process.on("warning", listen);
  try {
    const [stuck, moving] = stale();
    await refusesWritesDuring(stuck, async () => {
      const told = await deliver();
      ledger.row("Turbopack", () => {
        assert.equal(
          told.length,
          1,
          "a worker must warn once of a stale record that cannot move",
        );
        assert.ok(told[0]!.includes(stuck), told[0]);
        assert.notEqual(signal(moving), 0, "the other record moved");
      });
    });
    stale();
    const told = await deliver();
    ledger.row("Turbopack over records that move", () =>
      assert.deepEqual(told, []),
    );
  } finally {
    process.off("warning", listen);
  }
  ledger.throwIfFailed("a start over a record that cannot move");
}

/** `refusesWrites` over an asynchronous action. */
async function refusesWritesDuring(
  file: string,
  action: () => Promise<void>,
): Promise<boolean> {
  if (process.platform !== "win32" && process.getuid?.() === 0) return false;
  fs.chmodSync(file, 0o444);
  try {
    await action();
  } finally {
    fs.chmodSync(file, 0o600);
  }
  return true;
}
