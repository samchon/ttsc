import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies that no sequence of edits makes a ttsx run differ from the same run
 * without a cache, and that a run over unchanged inputs compiles nothing.
 *
 * A stored build is served without asking the compiler, so one input its proof
 * misses runs old code. Cases written per known input cannot find the unknown
 * one (samchon/ttsc#2211).
 *
 * 1. Prepare a project over the authored compiler: a config that extends another,
 *    two imports, a dependency and an entry.
 * 2. Apply random edits to every kind of file, and after each prepare the entry
 *    once with the store and once without it.
 * 3. Require the same failure or the same outputs, owners and entry; publish or
 *    park what the first one built, then prepare again and count compiles.
 *
 * @evidence contracts/testing.md#behavioral-verification The production preparation discovers, keys, compiles, proves, stores and restores over real files; only the compiler's answers are authored.
 * @evidence contracts/testing.md#independent-expectations The uncached run is the oracle: it reads no stored state, and each authored output names all its compile read, so any missed input shows as another text.
 * @evidence contracts/testing.md#distinguishing-cases Content, preferred candidates, membership, manifests, base and own configs, dependencies, type errors and restored texts are drawn in random order from fixed seeds, through both ways of storing a build.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project per seed and removes its runs. The compiler answers in process, so none starts.
 */
export async function test_runtime_builds_equal_a_fresh_compile_after_any_edit(): Promise<void> {
  let compiles = 0;
  let reuses = 0;
  for (const seed of [1, 2]) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsx-build-oracle-"),
    );
    const compiler = new AuthoredCompiler(root);
    const random = generator(seed);
    const pick = <T>(values: readonly T[]): T =>
      values[Math.floor(random() * values.length)]!;
    const at = (name: string): string => path.join(root, ...name.split("/"));
    const write = (name: string, value: unknown): void => {
      fs.mkdirSync(path.dirname(at(name)), { recursive: true });
      fs.writeFileSync(
        at(name),
        typeof value === "string" ? value : JSON.stringify(value),
      );
    };
    write("package.json", { name: "app" });
    write("base.json", { compilerOptions: { target: "es2022" } });
    write("tsconfig.json", { extends: "./base.json", include: ["src"] });
    write(
      "src/main.ts",
      'import { helper } from "./helper";\nimport { dep } from "dep";\nexport const main = 1;\n',
    );
    write("src/helper.tsx", "export const helper = 1;\n");
    write("src/other.ts", "export const other = 1;\n");
    write("node_modules/dep/package.json", { name: "dep" });
    write("node_modules/dep/index.d.ts", "declare const dep: number;\n");
    write("node_modules/dep/next.d.ts", "declare const dep: string;\n");

    const value = (): number => Math.floor(random() * 3);
    const edits: (() => void)[] = [
      () => write("src/helper.tsx", `export const helper = ${value()};\n`),
      () => write("src/other.ts", `export const other = ${value()};\n`),
      () => write("src/other.ts", 'export const other: number = "text";\n'),
      () => write("src/helper.ts", `export const helper = ${value()};\n`),
      () => fs.rmSync(at("src/helper.ts"), { force: true }),
      () => write("src/more/added.ts", `export const added = ${value()};\n`),
      () => fs.rmSync(at("src/more"), { recursive: true, force: true }),
      () => write("package.json", { name: "app", type: "module" }),
      () => write("package.json", { name: "app", version: `${value()}` }),
      () => write("src/more/package.json", { type: "module" }),
      () => write("base.json", { compilerOptions: { target: "es2023" } }),
      () => write("base.json", { compilerOptions: { strict: true } }),
      () =>
        write("tsconfig.json", {
          extends: "./base.json",
          compilerOptions: { sourceMap: pick([true, false]) },
          include: ["src"],
        }),
      () =>
        write("tsconfig.json", {
          extends: "./base.json",
          files: ["src/main.ts"],
        }),
      () =>
        write("node_modules/dep/package.json", {
          name: "dep",
          types: pick(["index.d.ts", "next.d.ts"]),
          description: `${value()}`,
        }),
      () =>
        write(
          "node_modules/dep/index.d.ts",
          `declare const dep: ${pick(["number", "string"])};\n`,
        ),
      // A nearer package shadows the outer one.
      () =>
        write("src/node_modules/dep/package.json", { name: "dep", nearer: 1 }),
      () => write("src/node_modules/dep/index.d.ts", "declare const dep: 1;\n"),
      () => fs.rmSync(at("src/node_modules"), { recursive: true, force: true }),
      () => write("unrelated.ts", `export const unrelated = ${value()};\n`),
    ];

    const prepare = async (cached: boolean, park: boolean) => {
      compiler.taken();
      let execution: ReturnType<typeof prepareExecution>;
      try {
        execution = compiler.run(() =>
          prepareExecution("src/main.ts", {
            cwd: root,
            cacheDir: at(".cache"),
            env: { TTSC_TSGO_BINARY: undefined },
            runtimeCache: cached,
            runtimeCacheKey: `oracle-${cached}`,
          }),
        );
      } catch (error) {
        return { compiled: compiler.taken().length, failure: String(error) };
      }
      const compiled = compiler.taken().length;
      try {
        const bundle = RuntimeEmitBundle.open(execution.emitDir);
        const relative = (file: string): string =>
          path.relative(execution.emitDir, file);
        return {
          compiled,
          entry: relative(execution.entryFile),
          format: execution.moduleOptions,
          outputs: Object.fromEntries(
            execution.outputs.map((name) => {
              const file = path.join(execution.emitDir, name);
              return [
                name,
                bundle === undefined
                  ? fs.readFileSync(file, "utf8")
                  : bundle.read(file),
              ];
            }),
          ),
          owners: Object.fromEntries(
            Object.entries(execution.emittedSources)
              .map(([file, owners]) => [relative(file), owners] as const)
              .sort(([a], [b]) => (a < b ? -1 : 1)),
          ),
        };
      } finally {
        for (const publication of execution.publications)
          if (park) publication.park();
          else
            for (;;) {
              const step = compiler.run(() => publication.step());
              if (step === true) break;
              if (step !== false) await step;
            }
        RuntimeEmitBundle.release();
        fs.rmSync(execution.cleanupDir, { recursive: true, force: true });
      }
    };

    const applied: string[] = [];
    for (let step = 0; step < 15; step++) {
      for (let count = step === 0 ? 0 : 1 + value(); count > 0; count--) {
        const index = Math.floor(random() * edits.length);
        applied.push(String(index));
        edits[index]!();
      }
      compiler.settle();
      const { compiled, ...cached } = await prepare(true, random() < 0.5);
      const { compiled: _, ...fresh } = await prepare(false, false);
      const story = `seed ${seed}, edits ${applied.join(" ")}`;
      assert.deepEqual(cached, fresh, story);
      compiles += compiled;
      if (cached.failure !== undefined) continue;
      const { compiled: again, ...repeated } = await prepare(true, false);
      assert.deepEqual(repeated, fresh, story);
      assert.equal(again, 0, `an unchanged project compiles again: ${story}`);
      reuses++;
    }
  }
  assert.ok(reuses > 12, `most random projects compile: ${reuses}`);
  assert.ok(compiles > 12, `most random edits compile: ${compiles}`);
}

/** Mulberry32, whose sequence is fixed by its seed. */
function generator(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
