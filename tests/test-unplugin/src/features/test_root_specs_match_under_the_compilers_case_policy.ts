import assert from "node:assert/strict";
import path from "node:path";

import type { ITtscProjectMembershipPolicy } from "../../../../packages/unplugin/src/core/tsconfig/ITtscProjectMembershipPolicy";
import { matchesProjectRootFile } from "../../../../packages/unplugin/src/core/tsconfig/matchesProjectRootFile";
import { policyUsesCaseSensitiveFileNames } from "../../../../packages/unplugin/src/core/tsconfig/policyUsesCaseSensitiveFileNames";

/**
 * Verifies root specs match under the case policy the membership policy
 * carries, the compiler's, rather than the platform's.
 *
 * TypeScript-Go matches a project's `include` under the case policy of the
 * filesystem its executable lives on: a case-sensitive compiler admits
 * `d.MIN.js` through `src/*.js` while it leaves `d.min.js` out, and it keeps a
 * `Src` spec from matching a `src` directory. The adapter chose the policy from
 * `process.platform`, so on a case-sensitive macOS volume or a case-insensitive
 * Linux one it decided another membership than the compiler
 * (samchon/ttsc#1545).
 *
 * 1. Build one policy per case answer over `src/*.js` and `Src/*.ts`.
 * 2. Assert the sensitive policy admits `d.MIN.js`, refuses `d.min.js`, and
 *    refuses `src/a.ts` for `Src/*.ts`.
 * 3. Assert the insensitive policy refuses both `.min.js` spellings and admits
 *    `src/a.ts`.
 * 4. Ask a policy with and without a reported answer twice. Assert that a report
 *    is never predicted over, and that a policy without one predicts once,
 *    since every module of a build asks (samchon/ttsc#2428).
 *
 * @evidence contracts/testing.md#behavioral-verification matchesProjectRootFile obeys the supplied case policy for .MIN.js exclusion and Src versus src matching rather than inferring policy from the running OS.
 * @evidence contracts/testing.md#independent-expectations Literal true/false outcomes follow the compiler membership policy: sensitive matching retains case differences while insensitive matching folds both min and directory spellings.
 * @evidence contracts/testing.md#distinguishing-cases The same three paths run under both explicit case answers, distinguishing uppercase min, canonical min and differently cased include directory. Both predictions contrast with both reports that contradict them, and the supplied predictor records each question.
 * @evidence contracts/testing.md#execution-ownership Calls matchesProjectRootFile with authored policy fixtures; both case-sensitivity answers (useCaseSensitiveFileNames true and false) are exercised in one source-unit entry on the host's own path grammar, with no OS matrix, filesystem or compiler host.
 */
export function test_root_specs_match_under_the_compilers_case_policy(): void {
  const root = path.resolve("/ttsc-root-case-policy");
  const policy = (
    useCaseSensitiveFileNames: boolean,
  ): ITtscProjectMembershipPolicy => ({
    excludedDirectories: [],
    inputExtensions: [".ts", ".js"],
    rootFileSpecs: {
      files: [],
      include: [path.join(root, "src", "*.js"), path.join(root, "Src", "*.ts")],
    },
    sources: [],
    useCaseSensitiveFileNames,
  });
  const file = (...parts: string[]): string => path.join(root, ...parts);

  const sensitive = policy(true);
  assert.equal(
    matchesProjectRootFile(file("src", "d.MIN.js"), sensitive, false),
    true,
    "a case-sensitive compiler admits d.MIN.js",
  );
  assert.equal(
    matchesProjectRootFile(file("src", "d.min.js"), sensitive, false),
    false,
  );
  assert.equal(
    matchesProjectRootFile(file("src", "a.ts"), sensitive, false),
    false,
    "Src does not name src",
  );

  const insensitive = policy(false);
  assert.equal(
    matchesProjectRootFile(file("src", "d.MIN.js"), insensitive, false),
    false,
    "a case-insensitive compiler folds .MIN.js",
  );
  assert.equal(
    matchesProjectRootFile(file("src", "d.min.js"), insensitive, false),
    false,
  );
  assert.equal(
    matchesProjectRootFile(file("src", "a.ts"), insensitive, false),
    true,
    "Src names src",
  );

  // Each row asks one policy twice: the answer, and what was predicted for it.
  const asked: string[] = [];
  for (const [reported, predicted, expected, predictions] of [
    [undefined, true, true, [root]],
    [undefined, false, false, [root]],
    [true, false, true, []],
    [false, true, false, []],
  ] as const) {
    asked.length = 0;
    const subject: ITtscProjectMembershipPolicy = {
      ...policy(true),
      rootFileSpecs: {
        files: [],
        include: [],
        root: { path: root, realpath: root },
      },
      useCaseSensitiveFileNames: reported,
    };
    const answer = () =>
      policyUsesCaseSensitiveFileNames(subject, ({ projectRoot }) => {
        asked.push(projectRoot);
        return predicted;
      });
    assert.deepEqual([answer(), answer()], [expected, expected]);
    assert.deepEqual(asked, predictions);
  }
}
