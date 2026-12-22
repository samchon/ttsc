import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { readEffectiveCompilerOptions } from "../../../../../packages/ttsc/src/compiler/internal/readEffectiveCompilerOptions";
import { prepareExecution } from "../../../../../packages/ttsc/src/launcher/internal/prepareExecution";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies the options of a response file are asked of the compiler once per
 * state of their inputs, whichever run asks.
 *
 * Every ttsx run with an `@file` argument started `tsc --showConfig` up to
 * three times although nothing had changed (samchon/ttsc#2618). A stored answer
 * that misses one input builds and serves a program under other options, so each
 * input moves here alone.
 *
 * 1. Ask twice from one state: only the first question starts the compiler.
 * 2. Move each input and one file that is none of them, and return to an earlier
 *    state.
 * 3. Fail the compiler, and move an input while it answers: neither is kept.
 * 4. Ask where an input cannot be named: the compiler answers every time.
 * 5. Prepare an entry inside the project and one outside it twice through the
 *    launcher: each second, unchanged run starts nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader, record store and launcher preparation run over real files; the authored compiler expands the response files and counts its commands.
 * @evidence contracts/testing.md#independent-expectations Every count and option value is a literal of the edit made before it.
 * @evidence contracts/testing.md#distinguishing-cases Each input moves alone, a source moves beside them, and a failed, a raced, a custom, a storeless and an unprovable question are separate rows.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project with its cache. No process starts.
 */
export function test_shown_options_outlive_the_run_that_asked_for_them(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-shown-options-"),
  );
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(
      at(name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  const cacheDir = at("node_modules/.cache/ttsc");
  const open = () =>
    PluginContentIdentities.open({ projectRoot: root, cacheDir, env: {} });
  const read = (
    args: readonly string[] = ["@flags.rsp"],
    binary?: string,
    records: () => PluginContentIdentities.Store | undefined = open,
  ) =>
    readEffectiveCompilerOptions(
      readProjectConfig({ cwd: root, tsconfig: at("tsconfig.json") }),
      args,
      binary,
      {},
      undefined,
      records,
    );
  // Each question opens the store as another process would.
  const ask = (...props: Parameters<typeof read>): unknown[] => {
    let foreign = 0;
    compiler.taken();
    const shown = compiler.run(
      () => read(...props),
      () => {
        foreign++;
        return { stdout: '{"compilerOptions":{},"files":[]}' };
      },
    );
    assert.notEqual(shown, null);
    return [
      compiler.taken().length + foreign,
      shown!("target"),
      shown!("strict"),
      shown!("module"),
    ];
  };

  // 1. One state, one question.
  const config = { extends: "./tsconfig.base.json", include: ["src"] };
  write("package.json", { name: "app" });
  write("tsconfig.base.json", { compilerOptions: { module: "commonjs" } });
  write("tsconfig.json", config);
  write("more.rsp", "--target es2022");
  write("src/main.ts", "export const main = 1;\n");
  write("tools/tool.ts", "export const tool = 1;\n");
  assert.notEqual(open(), undefined);
  write("flags.rsp", "--strict false");
  const args = ["@flags.rsp", "@more.rsp"];
  assert.deepEqual(ask(args), [1, "es2022", false, "commonjs"]);
  assert.deepEqual(ask(args), [0, "es2022", false, "commonjs"]);

  // 2. Every input alone.
  for (const [name, move, asked, target, strict, module] of [
    [
      "a source",
      () => write("src/more.ts", "export {};\n"),
      0,
      "es2022",
      false,
      "commonjs",
    ],
    [
      "a response file",
      () => write("more.rsp", "--target es2023"),
      1,
      "es2023",
      false,
      "commonjs",
    ],
    [
      "an earlier state",
      () => write("more.rsp", "--target es2022"),
      0,
      "es2022",
      false,
      "commonjs",
    ],
    [
      "the other response file",
      () => write("flags.rsp", "--strict true"),
      1,
      "es2022",
      true,
      "commonjs",
    ],
    [
      "a base config",
      () =>
        write("tsconfig.base.json", { compilerOptions: { module: "esnext" } }),
      1,
      "es2022",
      true,
      "esnext",
    ],
    [
      "the config",
      () =>
        write("tsconfig.json", {
          ...config,
          compilerOptions: { module: "commonjs" },
        }),
      1,
      "es2022",
      true,
      "commonjs",
    ],
    [
      "the compiler",
      () => fs.appendFileSync(compiler.binary, "another compiler\n"),
      1,
      "es2022",
      true,
      "commonjs",
    ],
  ] as const) {
    move();
    assert.deepEqual(ask(args), [asked, target, strict, module], name);
    assert.deepEqual(ask(args), [0, target, strict, module], `${name}, again`);
  }
  assert.deepEqual(
    ask([...args, "--target", "es2024"]),
    [1, "es2024", true, "commonjs"],
    "other arguments",
  );
  // A nested response file is an input although no argument names it. Its own
  // answer is written here, for the authored compiler does not nest.
  write("outer.rsp", "@inner.rsp");
  for (const strict of ["true", "false"]) {
    write("inner.rsp", `--strict ${strict}`);
    let asked = 0;
    for (let turn = 0; turn < 2; turn++)
      assert.equal(
        answerCommands(
          () => {
            asked++;
            return {
              stdout: `{"compilerOptions":{"strict":${strict}},"files":[]}`,
            };
          },
          () => read(["@outer.rsp"]),
        )!("strict"),
        strict === "true",
      );
    assert.equal(asked, 1, `nested ${strict}`);
  }

  // 3. Answers that prove nothing.
  write("more.rsp", "--target es2020");
  assert.equal(
    answerCommands(
      () => ({ status: 1 }),
      () => read(args),
    ),
    null,
  );
  assert.deepEqual(ask(args), [1, "es2020", true, "commonjs"]);
  for (const [name, text, after] of [
    ["more.rsp", "--target es2021", "--target es2019"],
    ["tsconfig.base.json", '{"compilerOptions":{}}', '{ "compilerOptions":{}}'],
  ] as const) {
    write(name, text);
    answerCommands(
      () => {
        write(name, after);
        return { stdout: '{"compilerOptions":{"target":"raced"},"files":[]}' };
      },
      () => read(args),
    );
    for (const state of [after, text]) {
      write(name, state);
      const [asked, target] = ask(args);
      assert.equal(asked, 1, `${name} moved meanwhile`);
      assert.notEqual(target, "raced");
    }
  }

  // 4. Inputs that cannot be named.
  write("custom/tsc", "");
  const always = (name: string, ...props: Parameters<typeof read>): void => {
    // The first start of a compiler can make it executable, which moves it.
    for (let turn = 0; turn < 3; turn++)
      assert.equal(ask(...props)[0], 1, name);
  };
  always("a custom compiler", args, at("custom/tsc"));
  always("no store", args, undefined, () => undefined);
  write("gated/base.json", {});
  write("node_modules/gated/base.json", {});
  write("node_modules/gated/package.json", {
    exports: { "./base.json": { default: "./base.json" } },
  });
  write("tsconfig.json", { ...config, extends: "gated/base.json" });
  always("a config behind a condition", args);
  write("tsconfig.json", config);

  // 5. The launcher starts nothing for an unchanged run.
  for (const entry of ["src/main.ts", "tools/tool.ts"])
    for (const run of ["first", "unchanged"]) {
      compiler.settle();
      compiler.taken();
      const execution = compiler.run(() =>
        prepareExecution(entry, {
          cwd: root,
          cacheDir,
          env: { TTSC_TSGO_BINARY: undefined },
          passthrough: args,
          runtimeCacheKey: "run",
        }),
      );
      const commands = compiler.taken();
      for (const publication of execution.publications) publication.park();
      RuntimeEmitBundle.release();
      fs.rmSync(execution.cleanupDir, { recursive: true });
      if (run === "first") assert.notEqual(commands.length, 0, entry);
      else assert.deepEqual(commands, [], entry);
    }
}
