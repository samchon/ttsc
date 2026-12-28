import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { configTextPremises } from "../../../../../packages/ttsc/src/compiler/internal/project/configTextPremises";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored answer rests on every text and every gap of its chain.
 *
 * An answer of the compiler is kept while the listed texts stay the same. A
 * file that a chain looked for and did not find must be listed too, since its
 * arrival changes the chain.
 *
 * 1. List a chain whose extended name is missing, a folder, and a file.
 * 2. Refuse a chain through a link, one with a package Node chose, and one read
 *    without its package inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The production list is taken from real chains.
 * @evidence contracts/testing.md#independent-expectations Hashes are computed from the authored texts.
 * @evidence contracts/testing.md#distinguishing-cases An absent file, a folder and a text have different records, and each refused chain has one listed twin.
 * @evidence contracts/testing.md#execution-ownership In-process reads inside a temporary folder.
 */
export function test_config_texts_stand_for_an_answer_only_when_complete(): void {
  const base = '{ "compilerOptions": { "strict": true } }';
  const ledger = new TestFailureLedger();
  const chain = (specifier: string, prepare?: (root: string) => void) => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": JSON.stringify({ extends: specifier }),
        "base.json": base,
        "shared/base.json": base,
      }),
    );
    prepare?.(root);
    const tsconfig = path.join(root, "tsconfig.json");
    return { project: readProjectConfig({ cwd: root, tsconfig }), root };
  };
  const listed = ({ project }: ReturnType<typeof chain>) => {
    const texts = configTextPremises(project.path, project);
    return texts && new Map(texts);
  };
  const digest = (text: string) =>
    crypto.createHash("sha256").update(text).digest("hex");

  for (const [label, specifier, prepare, gap] of [
    ["a complete name", "./base.json", undefined, undefined],
    ["a name without its extension", "./base", undefined, null],
    [
      "a name that a folder takes",
      "./base",
      (root: string) => fs.mkdirSync(path.join(root, "base")),
      "directory",
    ],
  ] as const)
    ledger.row(label, () => {
      const read = chain(specifier, prepare);
      assert.deepEqual(
        listed(read),
        new Map([
          [
            path.join(read.root, "tsconfig.json"),
            digest(JSON.stringify({ extends: specifier })),
          ],
          ...(gap === undefined
            ? []
            : ([[path.join(read.root, "base"), gap]] as const)),
          [path.join(read.root, "base.json"), digest(base)],
        ]),
      );
    });

  ledger.row("a config behind a link", () => {
    const linked = chain("./linked/base.json", (root) =>
      fs.symlinkSync(
        path.join(root, "shared"),
        path.join(root, "linked"),
        "junction",
      ),
    );
    assert.equal(listed(linked), undefined);
    assert.equal(listed(chain("./shared/base.json"))?.size, 2);
  });
  ledger.row("an unproven or partly recorded chain", () => {
    const { project } = chain("./base.json");
    assert.equal(
      configTextPremises(project.path, {
        ...project,
        configInputsComplete: false,
      }),
      undefined,
    );
    assert.equal(
      configTextPremises(project.path, {
        ...project,
        configPackageInputs: undefined,
      }),
      undefined,
    );
  });
  ledger.throwIfFailed("texts of a config chain");
}
