import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the answer of a TypeScript descriptor that only `ttsx` can evaluate
 * is kept until one of its inputs changes.
 *
 * Only the CommonJS evaluator kept its answers, so every launch started that
 * evaluator, let it fail, and ran `ttsx` for an unchanged descriptor
 * (samchon/ttsc#2298). The project installs no compiler and names one, which
 * `prepare()` did not pass to the evaluator (samchon/ttsc#2347).
 *
 * 1. Load a descriptor whose import has no extension twice; it runs once.
 * 2. Make the imported module print: every load runs it again, because a kept
 *    answer prints nothing.
 * 3. Restore the module: the first answer holds. Edit the `tsconfig.json` it is
 *    compiled under: it runs again.
 *
 * @evidence contracts/testing.md#behavioral-verification `TtscCompiler.prepare` runs the production loader, which starts the real evaluator and the real ttsx; the descriptor's own factory appends one byte to a log per run, and each load ends at the declared source that does not exist.
 * @evidence contracts/testing.md#independent-expectations The run counts are literals that follow from the edits; the refused source carries the name the imported module exports.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged, a printing, a restored and a reconfigured descriptor; without the kept answer the second load already counts two, and without the named compiler the first one fails.
 * @evidence contracts/testing.md#execution-ownership A unit over private files and a private cache. The loads stop before source admission completes, so no Go tool or plugin build runs. `ttsx` itself is the evaluator under test.
 */
export function test_typescript_descriptor_answer_is_kept_until_an_input_changes(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-typescript-descriptor-"),
  );
  const log = path.join(root, "runs.log");
  const member = path.join(root, "plugin", "name.ts");
  const config = path.join(root, "plugin", "tsconfig.json");
  const quiet = 'export const name: string = "kept";\n';
  const options = {
    module: "esnext",
    moduleResolution: "bundler",
    target: "es2022",
  };
  TestProject.writeFiles(root, {
    "package.json": '{"private":true,"type":"module"}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: { plugins: [{ transform: "./plugin/index.ts" }] },
      files: [],
    }),
    "plugin/tsconfig.json": JSON.stringify({ compilerOptions: options }),
    "plugin/name.ts": quiet,
    "plugin/index.ts": [
      "// @ts-nocheck",
      'import fs from "node:fs";',
      'import { name } from "./name";',
      "export default () => {",
      `  fs.appendFileSync(${JSON.stringify(log)}, "x");`,
      '  return { name, source: "./absent-" + name, hostInputHashes: {} };',
      "};",
      "",
    ].join("\n"),
  });
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const runsAfterLoad = (): number => {
    assert.throws(
      () =>
        new TtscCompiler({
          binary: TestProject.TSGO_BINARY,
          cacheDir: path.join(root, "cache"),
          cwd: root,
          env,
          tsconfig: path.join(root, "tsconfig.json"),
        }).prepare(),
      /plugin "kept" source does not exist/,
    );
    return fs.readFileSync(log, "utf8").length;
  };
  assert.equal(runsAfterLoad(), 1, "first load");
  assert.equal(runsAfterLoad(), 1, "unchanged");
  fs.writeFileSync(member, `console.error("descriptor noise");\n${quiet}`);
  assert.equal(runsAfterLoad(), 2, "edited member");
  assert.equal(runsAfterLoad(), 3, "an answer that printed is not kept");
  fs.writeFileSync(member, quiet);
  assert.equal(runsAfterLoad(), 3, "restored member");
  fs.writeFileSync(
    config,
    JSON.stringify({ compilerOptions: { ...options, target: "es2023" } }),
  );
  assert.equal(runsAfterLoad(), 4, "edited tsconfig");
}
