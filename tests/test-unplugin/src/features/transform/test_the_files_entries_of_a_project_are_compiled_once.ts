import assert from "node:assert/strict";
import path from "node:path";

import type { ITtscProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/ITtscProjectMembershipPolicy";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { containsProjectRootFile } from "../../../../../packages/unplugin/src/core/tsconfig/containsProjectRootFile";

/**
 * Verifies the `files` entries of a project are read for the first questions
 * about its excluded modules and for none after them.
 *
 * Each question about such a module had the entries compiled again. A test
 * runner asks one for every test file of an excluded folder, and the list can
 * be long (samchon/ttsc#3952).
 *
 * 1. Ask about an excluded module that `files` lists and one that it does not.
 * 2. Ask about other excluded modules, and count what is read of the entries.
 * 3. Ask with a new policy of the same project, whose entries count anew.
 *
 * @evidence contracts/testing.md#behavioral-verification containsProjectRootFile runs with a policy whose list of files counts each entry that is read.
 * @evidence contracts/testing.md#independent-expectations The compiler takes a listed file although `exclude` names its folder, and no other file of that folder. A pattern that is kept needs its entry no more.
 * @evidence contracts/testing.md#distinguishing-cases A listed against an unlisted module, a first against a later question, and a kept against a replaced policy.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored paths. No file is read.
 */
export function test_the_files_entries_of_a_project_are_compiled_once(): void {
  const root = path.resolve("/listed-files");
  const at = (name: string): string => path.join(root, name);
  let reads = 0;
  const project = (): ITtscProjectMembershipPolicy => ({
    ...PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
    excludedDirectories: [at("tests")],
    rootFileSpecs: {
      files: new Proxy([at("tests/setup.ts"), at("tests/globals.ts")], {
        get: (target, key, receiver) => {
          if (typeof key === "string" && /^\d+$/.test(key)) ++reads;
          return Reflect.get(target, key, receiver);
        },
      }),
      include: [at("**/*")],
    },
    useCaseSensitiveFileNames: true,
  });
  /** The answers for some modules, and the entries read for them. */
  const ask = (policy: ITtscProjectMembershipPolicy, ...names: string[]) => {
    reads = 0;
    const answers = names.map((name) =>
      containsProjectRootFile(at(name), policy),
    );
    return { answers, read: reads !== 0 };
  };

  const policy = project();
  assert.deepEqual(ask(policy, "tests/setup.ts", "tests/a.ts"), {
    answers: [true, false],
    read: true,
  });
  assert.deepEqual(
    ask(policy, "tests/b.ts", "tests/globals.ts", "tests/a.ts", "src/main.ts"),
    { answers: [false, true, false, true], read: false },
    "the kept patterns answer",
  );
  assert.deepEqual(ask(project(), "tests/globals.ts", "tests/b.ts"), {
    answers: [true, false],
    read: true,
  });
}
