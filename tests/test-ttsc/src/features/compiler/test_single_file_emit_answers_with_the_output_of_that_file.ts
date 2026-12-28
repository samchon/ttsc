import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { runSingleFileEmit } from "../../../../../packages/ttsc/src/compiler/internal/runSingleFileEmit";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies that emitting one file returns the output of exactly that file.
 *
 * The whole project is built into a private folder, so every neighbour's output
 * lies beside the wanted one, some under the same name. Choosing by name prints
 * another module, and choosing nothing in silence prints an empty one.
 *
 * 1. Name each of two files with one basename by every spelling of its path, with
 *    a discovered and a named config and with a forwarded root.
 * 2. Write the result to a file whose folder does not exist.
 * 3. Name files the project does not emit, and break the project.
 * 4. Switch the output off, and require only that the project holds the file.
 * 5. Refuse the removal of the private folder, after an answer and after a
 *    failure, and require both causes of the second.
 *
 * @evidence contracts/testing.md#behavioral-verification The production operation selects the project, builds it, finds the owner of each output and cleans up over real files; only the compiler is answered.
 * @evidence contracts/testing.md#independent-expectations Each source exports a name of its own, so the returned text says which file it came from.
 * @evidence contracts/testing.md#distinguishing-cases Two files of one name, five spellings, a declaration, an excluded and a missing file, a type error and a broken config. A check accepts the declaration that an emit refuses, and both refuse the excluded file. A refused removal is the error of an emit that had an answer, and does not hide another failure.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no compiler starts.
 */
export function test_single_file_emit_answers_with_the_output_of_that_file(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-one-file-"));
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const config = '{"compilerOptions":{"target":"es2022"},"include":["src"]}';
  const first =
    'import { second } from "../b/index";\nexport const first = 1;\n';
  TestProject.writeFiles(root, {
    "package.json": '{"name":"app"}',
    "tsconfig.json": config,
    "src/a/index.ts": first,
    "src/b/index.ts": "export const second = 2;\n",
    "src/types.d.ts": "declare const declared: number;\n",
    "outside.ts": "export const outside = 3;\n",
  });
  fs.symlinkSync(at("src"), at("linked"), "junction");
  const compiler = new AuthoredCompiler(root);
  const programs: string[][] = [];
  /** The codes the last build handed to its watch. */
  let reported: number[] = [];
  /** What a watch remembers of the list before. */
  const lastProgramFile = {};
  const emit = (
    options: Partial<Parameters<typeof runSingleFileEmit>[0]> & {
      file: string;
    },
    selected = false,
  ): string =>
    compiler.run(() =>
      runSingleFileEmit(
        {
          binary: compiler.binary,
          cwd: root,
          lastProgramFile,
          onProgramFiles: (files, diagnostics) => {
            programs.push([...files]);
            reported = diagnostics.map(({ code }) => Number(code));
          },
          plugins: false,
          ...options,
        },
        // The command line selects the project before it asks for the file.
        selected
          ? CompilerProjectSelection.read({ cwd: root, ...options })
          : undefined,
      ),
    );
  /** The private folder of the last build, which must be gone. */
  const released = (name: string): void => {
    const commands = compiler.taken();
    assert.notEqual(commands.length, 0, name);
    const { args } = commands[0]!;
    const folder = args[args.lastIndexOf("--outDir") + 1]!;
    assert.match(path.basename(folder), /^ttsc-single-file-/, name);
    assert.equal(path.relative(root, folder).startsWith(".."), true, name);
    assert.equal(fs.existsSync(folder), false, name);
  };

  // 1. Every spelling of both files.
  const ledger = new TestFailureLedger();
  for (const [name, options] of [
    ["a relative path", {}],
    ["an absolute path", { file: at("src/a/index.ts") }],
    ["a linked folder", { file: "linked/a/index.ts" }],
    ["another working directory", { cwd: at("src"), file: "a/index.ts" }],
    ["a named config", { tsconfig: "tsconfig.json" }],
    ["a forwarded root", { passthrough: ["--rootDir", "src"] }],
  ] as [string, Partial<Parameters<typeof runSingleFileEmit>[0]>][])
    ledger.row(name, () => {
      try {
        const text = emit({ file: "src/a/index.ts", ...options });
        assert.match(text, /export const first = 1;/);
        assert.doesNotMatch(text, /const second/);
        assert.equal(compiler.commands.length, 1, "one compile");
        released(name);
      } finally {
        compiler.taken();
      }
    });
  assert.match(emit({ file: "src/b/index.ts" }), /export const second = 2;/);
  released("the other file");
  for (const files of programs)
    for (const file of ["src/a/index.ts", "src/b/index.ts"])
      assert.equal(
        files.includes(at(file)),
        true,
        "the watch learns the files",
      );

  // 2. The result goes where the caller asked, relative to its own directory.
  const text = emit({
    cwd: at("src"),
    file: "a/index.ts",
    out: "../printed/deep/a.js",
  });
  assert.equal(fs.readFileSync(at("printed/deep/a.js"), "utf8"), text);
  released("an output file");
  assert.equal(fs.existsSync(at("src/a/index.js")), false);

  // 3. A file without an output, and a project without one.
  for (const file of ["outside.ts", "src/types.d.ts"])
    ledger.row(`nothing is emitted for ${file}`, () => {
      try {
        assert.throws(
          () => emit({ file, out: "refused.js" }),
          /tsconfig\.json emitted no JavaScript owned by .*(outside|types\.d)\.ts/,
        );
        released(file);
      } finally {
        compiler.taken();
      }
    });
  assert.throws(() => emit({ file: "src/absent.ts", out: "refused.js" }));
  compiler.taken();
  const known = programs.length;
  fs.writeFileSync(at("src/b/index.ts"), 'export const second: number = "";\n');
  // A failed build can print only part of its list. A counted listing proves
  // the first answer. The next failure repeats the whole list for the same
  // selection (#2461, #3540). Neither run needs a separate config query.
  const memory = {};
  for (const [name, runs] of [
    ["nothing known", 2],
    ["the same complete list", 1],
  ] as const) {
    assert.throws(
      () =>
        emit({
          file: "src/a/index.ts",
          lastProgramFile: memory,
          out: "refused.js",
        }),
      /ttsc single-file emit exited \d+\n[^]*src\/b\/index\.ts[^]*TS2322/,
    );
    assert.equal(compiler.commands.length, runs, name);
    released("a type error elsewhere");
    assert.deepEqual(programs.at(-1), programs[known - 1], name);
  }
  assert.equal(programs.length, known + 2, "each failed build names its files");
  assert.deepEqual(reported, [2322], "and what it failed for");
  fs.writeFileSync(at("src/b/index.ts"), "export const second = 2;\n");
  fs.writeFileSync(at("tsconfig.json"), "{");
  assert.throws(() => emit({ file: "src/a/index.ts", out: "refused.js" }));
  assert.equal(fs.existsSync(at("refused.js")), false);

  fs.writeFileSync(at("tsconfig.json"), config);
  assert.match(emit({ file: "src/a/index.ts" }), /export const first = 1;/);
  compiler.taken();

  // 4. Without output the answer is empty, so it must say that the file was
  // checked at all.
  const passthrough = ["--noEmit"];
  for (const file of ["src/a/index.ts", "linked/a/index.ts", "src/types.d.ts"])
    ledger.row(`a check of ${file}`, () => {
      try {
        assert.equal(emit({ file, passthrough }, true), "");
        assert.equal(compiler.commands.length, 1, "one compile");
        released(file);
      } finally {
        compiler.taken();
      }
    });
  assert.throws(
    () => emit({ file: "outside.ts", passthrough }, true),
    /tsconfig\.json did not report .*outside\.ts in its Program/,
  );
  released("a check of a file outside the project");
  assert.equal(fs.existsSync(at("src/a/index.js")), false);
  ledger.throwIfFailed("A file was answered with the wrong output");

  // 5. A file that another program holds open keeps its folder on Windows.
  const refused = new Error("the folder is in use");
  const removals: string[] = [];
  const edges = {
    remove: (folder: string): never => {
      removals.push(path.basename(folder));
      fs.rmSync(folder, { recursive: true });
      throw refused;
    },
  };
  assert.throws(
    () => emit({ edges, file: "src/a/index.ts" }),
    (error) => error === refused,
  );
  assert.throws(
    () => emit({ edges, file: "outside.ts" }),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /emission and temporary output cleanup/);
      assert.deepEqual(error.errors, [error.cause, refused]);
      assert.match(String(error.cause), /emitted no JavaScript owned by/);
      return true;
    },
  );
  assert.equal(removals.length, 2, "each emit removes its folder once");
  for (const folder of removals) assert.match(folder, /^ttsc-single-file-/);
}
