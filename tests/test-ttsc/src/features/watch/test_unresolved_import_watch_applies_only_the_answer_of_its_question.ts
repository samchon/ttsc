import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

type Answer = { files: string[]; places: UnresolvedImportPlace[] };

/**
 * Verifies the compiler's late answer is applied to the imports it was asked
 * about and to no others.
 *
 * 1. Fail the question: it is reported once and not repeated before the next
 *    build reports the same imports, which asks again.
 * 2. Report other imports while a question is open: neither its answer nor its
 *    failure counts, and the new imports are asked for.
 * 3. Close while a question is open: neither an answer nor a failure does
 *    anything.
 * 4. Answer with places that exist by now: one file is named, a directory or
 *    several files are not, since no single file stands for them.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner takes authored answers over real files; its questions, reports, builds and watches are observed.
 * @evidence contracts/testing.md#independent-expectations Each answer belongs to one authored question, so whether it counts is known before it arrives.
 * @evidence contracts/testing.md#distinguishing-cases An answer and a failure, each in time, after other imports and after the close; one file, one directory and two files.
 * @evidence contracts/testing.md#execution-ownership One in-process owner per step over a test-owned directory; no compiler or native watch starts.
 */
export async function test_unresolved_import_watch_applies_only_the_answer_of_its_question(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unresolved-answer-"),
  );
  const at = (name: string): string => path.join(base, name);
  for (const name of ["one.ts", "two.ts"]) fs.writeFileSync(at(name), "");
  fs.mkdirSync(at("directory"));
  const file = (name: string): UnresolvedImportPlace => ({
    kind: "file",
    path: at(name),
  });
  const answer = (...places: UnresolvedImportPlace[]): Answer => ({
    files: [],
    places,
  });
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const open = () => {
    const backend = authorDirectoryWatches();
    const builds: (string | undefined)[] = [];
    const errors: unknown[] = [];
    const questions: {
      reject: (error: Error) => void;
      resolve: (answer: Answer) => void;
    }[] = [];
    const watch = new UnresolvedImportWatch({
      hears: () => () => false,
      holds: () => false,
      locate: () =>
        new Promise<Answer>((resolve, reject) =>
          questions.push({ reject, resolve }),
        ),
      onAppear: (location) => builds.push(location),
      onError: (error) => errors.push(error),
      openDirectoryWatch: backend.open,
    });
    return {
      builds,
      errors,
      follow: async (imports: string): Promise<void> => {
        watch.follow(imports);
        await turn();
      },
      questions,
      watch,
      watched: () => backend.watches.filter(({ active }) => active).length,
    };
  };

  // 1.
  const failing = open();
  await failing.follow("a");
  const failure = new Error("the compiler failed");
  failing.questions[0]!.reject(failure);
  await turn();
  assert.deepEqual(failing.errors, [failure]);
  assert.equal(failing.watch.pending, undefined);
  assert.equal(failing.questions.length, 1, "nothing asks again by itself");
  await failing.follow("a");
  assert.equal(failing.questions.length, 2, "the next report asks again");
  failing.questions[1]!.resolve(answer(file("later.ts")));
  await turn();
  assert.equal(failing.watched(), 1);
  await failing.follow("a");
  assert.equal(failing.questions.length, 2);
  assert.equal(failing.errors.length, 1);
  failing.watch.close();

  // 2.
  for (const settle of ["resolve", "reject"] as const) {
    const moving = open();
    await moving.follow("a");
    await moving.follow("b");
    assert.equal(moving.questions.length, 1, "one question at a time");
    if (settle === "resolve")
      moving.questions[0]!.resolve(answer(file("one.ts")));
    else moving.questions[0]!.reject(failure);
    await turn();
    assert.deepEqual(moving.builds, [], `${settle}: of other imports`);
    assert.deepEqual(moving.errors, []);
    assert.equal(moving.questions.length, 2);
    assert.equal(moving.watched(), 0);
    moving.questions[1]!.resolve(answer(file("later.ts")));
    await turn();
    assert.equal(moving.watched(), 1);
    assert.equal(moving.watch.pending, undefined);
    moving.watch.close();
  }

  // 3.
  for (const settle of ["resolve", "reject"] as const) {
    const closing = open();
    await closing.follow("a");
    closing.watch.close();
    if (settle === "resolve")
      closing.questions[0]!.resolve(answer(file("one.ts"), file("later.ts")));
    else closing.questions[0]!.reject(failure);
    await turn();
    assert.deepEqual(closing.builds, [], `${settle}: after the close`);
    assert.deepEqual(closing.errors, []);
    assert.equal(closing.watched(), 0);
    assert.equal(closing.watch.pending, undefined);
    await closing.follow("b");
    assert.equal(closing.questions.length, 1);
  }

  // 4.
  for (const [places, build] of [
    [[file("one.ts")], at("one.ts")],
    [[{ kind: "directory", path: at("directory") }], undefined],
    [[file("one.ts"), file("two.ts")], undefined],
  ] as [UnresolvedImportPlace[], string | undefined][]) {
    const appearing = open();
    await appearing.follow("a");
    appearing.questions[0]!.resolve(answer(...places));
    await turn();
    assert.deepEqual(appearing.builds, [build]);
    appearing.watch.close();
  }
}
