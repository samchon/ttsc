import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorResidentCompiler } from "../../internal/authorResidentCompiler";

/**
 * Verifies a resident host never answers for a compiler installed after it, and
 * what each cycle reads to know that.
 *
 * The host holds the compiler it was started for. After an installation it
 * would go on with the former one, and selecting the compiler anew at every
 * save would cost more than the question itself (samchon/ttsc#2729).
 *
 * 1. Install another commit, another version and another executable: each starts
 *    a new host once. While every file seems to stay, nothing is selected
 *    again. Remove the compiler, put it back, and install one without a commit.
 * 2. Record one file twice while it moves: the selection is not proven.
 * 3. Save below one, two and three directories: each cycle asks about two files
 *    for each directory and three of the installation, also after an edited
 *    manifest, which keeps the host.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session selects the compiler of a real package layout and proves it anew at each cycle; the processes are supplied.
 * @evidence contracts/testing.md#independent-expectations The files to ask about follow from the resolution of a package from each directory upward, and are listed by hand.
 * @evidence contracts/testing.md#distinguishing-cases A moved manifest, a moved executable, a removed one and one that seems to stay; one, two and three directories; a manifest edited beside the same compiler.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned projects; no compiler, host or plugin build starts.
 */
export async function test_a_watch_proves_the_installed_compiler_before_it_asks_its_host(): Promise<void> {
  const ledger = new TestFailureLedger();
  const edited = 'tsc {"changed":["index.ts"]}';

  await ledger.rowAsync("another compiler", async () => {
    const watch = authorResidentCompiler();
    try {
      const change = { changed: [watch.index] };
      // Each manifest is longer than the former, whatever the clock's step is.
      let padding = "";
      const install = (manifest: Record<string, unknown>): void =>
        fs.writeFileSync(
          watch.at("node_modules", "typescript", "package.json"),
          JSON.stringify({ name: "typescript", ...manifest }) +
            (padding += " "),
        );
      const renewed = ["tsc ends", "tsc starts", "tsc {}"];
      await watch.run({});
      for (const [version, gitHead] of [
        ["7.1.2", "fedcba9876543210"],
        ["7.1.3", "fedcba9876543210"],
      ] as const) {
        install({ version, gitHead });
        assert.deepEqual(await watch.steps(change), renewed, version);
        assert.deepEqual(watch.starts.at(-1)!.args.slice(0, 3), [
          watch.compiler,
          version,
          gitHead,
        ]);
        assert.deepEqual(await watch.steps(change), [edited], version);
      }

      // While no file seems moved, nothing is selected again: a selection would
      // find this one.
      watch.setStill(true);
      install({ version: "7.1.4", gitHead: "fedcba9876543210" });
      assert.deepEqual(await watch.steps(change), [edited]);
      watch.setStill(false);
      assert.deepEqual(await watch.steps(change), renewed);

      // Only the executable: its size differs whatever the clock's step is.
      fs.writeFileSync(watch.compiler, "another");
      assert.deepEqual(await watch.steps(change), renewed);
      assert.deepEqual(await watch.steps(change), [edited]);

      // A package manager removes the former compiler before it writes the
      // next.
      fs.rmSync(watch.compiler);
      await assert.rejects(watch.run(change), /existing absolute path/);
      assert.deepEqual(watch.log, ["tsc ends"]);
      fs.writeFileSync(watch.compiler, "");
      assert.deepEqual(await watch.steps(change), ["tsc starts", "tsc {}"]);

      install({ version: "7.1.3" });
      assert.deepEqual(await watch.steps(change), ["tsc ends", "compile"]);
    } finally {
      await watch.close();
    }
  });

  ledger.row("a file that moves between two reads of one selection", () => {
    let state = "first";
    const inputs = new CompilerInputs(() => state);
    inputs.record("manifest");
    assert.equal(inputs.unchanged(), true);
    state = "second";
    inputs.record("manifest");
    assert.equal(inputs.recorded("manifest"), "first");
    assert.equal(inputs.unchanged(), false);
  });

  // Two more for each directory below the installation, and none for a file.
  for (const levels of [["."], [".", "apps"], [".", "apps", "apps/view"]])
    await ledger.rowAsync(`a config in ${levels.at(-1)}`, async () => {
      const watch = authorResidentCompiler();
      try {
        const { at, installation } = watch;
        const declare = (manifest: Record<string, unknown>): void =>
          fs.writeFileSync(
            at("package.json"),
            JSON.stringify({
              devDependencies: { typescript: "7" },
              ...manifest,
            }),
          );
        declare({});
        const tsconfig = at(levels.at(-1)!, "tsconfig.json");
        fs.mkdirSync(path.dirname(tsconfig), { recursive: true });
        fs.writeFileSync(tsconfig, "{}");
        const typescript = path.join("node_modules", "typescript");
        const expected = [
          ...levels.flatMap((level) => [
            at(level, "package.json"),
            at(level, typescript, "package.json"),
          ]),
          at(typescript, installation, "package.json"),
          at(installation, "package.json"),
          watch.compiler,
        ].sort();
        const change = { changed: [watch.index] };
        await watch.run({}, { tsconfig });
        for (const text of ["a save", "a save after an edited manifest"]) {
          assert.deepEqual(await watch.steps(change, { tsconfig }), [edited]);
          assert.deepEqual([...watch.stamped].sort(), expected, text);
          // The same compiler of an edited manifest keeps its host.
          declare({ name: "edited" });
          assert.deepEqual(await watch.steps(change, { tsconfig }), [edited]);
        }
      } finally {
        await watch.close();
      }
    });
  ledger.throwIfFailed("the proof of the installed compiler failed");
}
