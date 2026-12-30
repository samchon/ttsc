import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerInputs";
import { digestFile } from "../../../../../packages/ttsc/src/internal/digestFile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorResidentCompiler } from "../../internal/authorResidentCompiler";

/**
 * Verifies a watch drops its warm host for another compiler and never for a new
 * change time alone, and how often it reads the compiler to know that.
 *
 * A package manager that links the installed compiler into another project
 * moves the change time of the file, and so does the first start of a new
 * executable on Windows. The next save then loaded the whole project and wrote
 * every output again (samchon/ttsc#4051).
 *
 * 1. Watch a project. The first build reads the compiler once.
 * 2. Save: the host answers and the compiler is not read.
 * 3. Move the change time of the compiler alone, then save: the same host answers,
 *    and the compiler is read once. The next save reads nothing.
 * 4. Do that once more, so the state kept after a comparison is compared too.
 * 5. Write another compiler with an equal size and modification time, and save:
 *    another host starts. The next save asks that one and reads nothing.
 * 6. Move the change time in the first build, after the compiler was selected and
 *    before it is read: the first save keeps the host too.
 * 7. Compare records themselves: a content nobody read, or read only after more
 *    than the change time had moved, never counts as the same. A change time
 *    that moves before the read or during it leaves the content known.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session proves a real file at each cycle. The case observes which host answers and each read of the content; the hosts are supplied.
 * @evidence contracts/testing.md#independent-expectations The case makes each change itself, so it knows whether the bytes are the same. It checks by the metadata that only the change time moved.
 * @evidence contracts/testing.md#distinguishing-cases Code that compares the change time loses the host in step 3. Code that leaves it out keeps the former host in step 5. Code that forgets the new state reads the compiler at every later save. Code that trusts only a compiler at rest since its selection loses the host in step 6.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned projects. No compiler or host starts, and file operations move the change time.
 */
export async function test_a_watch_keeps_its_host_while_the_compiler_is_the_same(): Promise<void> {
  const ledger = new TestFailureLedger();
  const kept = ['tsc {"changed":["index.ts"]}'];

  await ledger.rowAsync("the host of a watch", async () => {
    const watch = authorResidentCompiler();
    const { compiler, contents } = watch;
    const reads: [cycle: string, count: number][] = [];
    const save = async (cycle: string, expected = kept): Promise<void> => {
      const steps = await watch.steps({ changed: [watch.index] });
      assert.deepEqual(steps, expected, cycle);
      assert.ok(contents.every((file) => file === compiler));
      reads.push([cycle, contents.length]);
    };
    try {
      write(compiler, "one compiler");
      await watch.run({});
      reads.push(["the first build", contents.length]);
      await save("an ordinary save");
      for (const time of ["first", "second"]) {
        moveChangeTime(compiler);
        await save(`a save behind the ${time} new change time`);
        await save(`a save after the ${time} comparison`);
      }
      moveChangeTime(compiler, "two compiler");
      await save("a save behind another compiler", [
        "tsc ends",
        "tsc starts",
        "tsc {}",
      ]);
      await save("a save after another compiler");
      assert.deepEqual(reads, [
        ["the first build", 1],
        ["an ordinary save", 0],
        ["a save behind the first new change time", 1],
        ["a save after the first comparison", 0],
        ["a save behind the second new change time", 1],
        ["a save after the second comparison", 0],
        // Compared with the former one, and read for the next comparison.
        ["a save behind another compiler", 2],
        ["a save after another compiler", 0],
      ]);
    } finally {
      await watch.close();
    }
  });

  await ledger.rowAsync(
    "a compiler that moves in the first build",
    async () => {
      const watch = authorResidentCompiler();
      const { compiler, contents } = watch;
      const save = () => watch.steps({ changed: [watch.index] });
      try {
        write(compiler, "one compiler");
        const readBefore: number[] = [];
        await watch.run(
          {},
          {
            // The build reports these files once it has selected the compiler.
            onDescriptorInputs: () => {
              readBefore.push(contents.length);
              moveChangeTime(compiler);
            },
          },
        );
        assert.deepEqual(readBefore, [0], "it moves before the read");
        assert.equal(contents.length, 1, "the first build");
        assert.deepEqual(await save(), kept, "the first save");
        assert.equal(contents.length, 1, "the first save compares");
        assert.deepEqual(await save(), kept, "the second save");
        assert.equal(contents.length, 0, "the second save reads nothing");
      } finally {
        await watch.close();
      }
    },
  );

  ledger.row("a content that is not known", () => {
    const file = path.join(TestProject.tmpdir("ttsc-compiler-content-"), "tsc");
    write(file, "one compiler");
    // The change time is the last field of a stamp.
    let state = "1:1";
    const record = (digest?: typeof digestFile): CompilerInputs => {
      const inputs = new CompilerInputs(() => state, digest);
      inputs.record(file);
      return inputs;
    };
    const unread = record();
    const read = record();
    read.readContent(file);
    state = "2:1";
    const late = record();
    state = "3:1";
    late.readContent(file);
    const linked = record();
    let reads = 0;
    const started = record((source) => {
      const digest = digestFile(source);
      if (++reads === 1) moveChangeTime(source);
      return digest;
    });
    state = "3:2";
    linked.readContent(file);
    started.readContent(file);
    assert.equal(reads, 2, "a second read behind a change time that moved");

    state = "3:3";
    const next = record();
    assert.equal(next.holdsSame(unread, file), false, "never read");
    assert.equal(next.holdsSame(late, file), false, "read too late");
    assert.equal(next.holdsSame(linked, file), true, "moved before the read");
    assert.equal(next.holdsSame(started, file), true, "moved in the read");
    assert.equal(next.holdsSame(read, file), true, "the same bytes");
    // What a comparison confirmed is known from then on.
    state = "4:1";
    assert.equal(record().holdsSame(next, file), true, "confirmed");
    fs.writeFileSync(file, "another compiler");
    assert.equal(record().holdsSame(next, file), false, "other bytes");
    fs.rmSync(file);
    assert.equal(record().holdsSame(next, file), false, "a missing file");
  });
  ledger.throwIfFailed("a warm host did not follow its compiler");
}

/** A modification time in whole seconds, which every filesystem gives back. */
const WRITTEN = new Date("2026-01-02T03:04:05Z");

/** Write a file with that modification time. */
function write(file: string, text: string): void {
  fs.writeFileSync(file, text);
  fs.utimesSync(file, WRITTEN, WRITTEN);
}

/**
 * Give a file a new change time as a package manager does that links it, and
 * other bytes of the same length where `text` has them. Its size, its identity
 * and its modification time stay as they are.
 */
function moveChangeTime(file: string, text?: string): void {
  const state = () => {
    const stat = fs.statSync(file, { bigint: true });
    return {
      changed: stat.ctimeNs,
      others: [stat.dev, stat.ino, stat.size, stat.mtimeNs],
    };
  };
  const before = state();
  if (text !== undefined) fs.writeFileSync(file, text);
  const link = `${file}.link`;
  // Two changes within one step of the clock share their time.
  do {
    fs.linkSync(file, link);
    fs.unlinkSync(link);
    fs.utimesSync(file, WRITTEN, WRITTEN);
  } while (state().changed === before.changed);
  assert.deepEqual(state().others, before.others);
}
