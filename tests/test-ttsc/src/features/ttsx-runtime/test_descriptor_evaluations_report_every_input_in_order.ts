import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredProgram } from "../../internal/AuthoredProgram";

/**
 * Verifies that a descriptor evaluation reports each module it loaded, in one
 * order on both of its channels, and calls itself incomplete when it could not.
 *
 * The plugin loader reuses a descriptor's answer while its reported inputs
 * stand. A lost line, or a report that claims to be whole without its file,
 * keeps an answer whose module has changed (samchon/ttsc#2350).
 *
 * 1. Load several modules and a TypeScript one under the real hooks, and compare
 *    the report file with the snapshot the evaluator returns.
 * 2. Edit the TypeScript module, and give a directory as the report file: the
 *    modules still run, and the edited one is new.
 * 3. Name no report file, and let another hook select a file that is not there.
 * 4. Run a source that imports a built-in module, one that imports a type, and one
 *    whose emit holds what the compiler read from another file: only the last
 *    evaluation is incomplete.
 *
 * @evidence contracts/testing.md#behavioral-verification The real hooks, recorder and report run under Node's module loader in a thread and write a real file.
 * @evidence contracts/testing.md#independent-expectations The module list is authored, each member names its own index, and the order is that of the requests.
 * @evidence contracts/testing.md#distinguishing-cases One written report against a refused, a missing and an unproved one; a lookup that finds nothing stays an ordinary, complete observation.
 * @evidence contracts/testing.md#execution-ownership One unit owns the project; each evaluator thread has ended when its result is read, and no process starts.
 */
export async function test_descriptor_evaluations_report_every_input_in_order(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-report-"),
  );
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, name);
  const members = Array.from({ length: 5 }, (_, index) =>
    at(`member-${index}.cjs`),
  );
  members.forEach((file, index) =>
    fs.writeFileSync(file, `module.exports = ${index};\n`),
  );
  fs.writeFileSync(
    at("evaluator.cjs"),
    `const values = [];
process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE = "1";
for (const file of JSON.parse(process.argv[2])) values.push(require(file));
try { require("./nowhere.cjs"); } catch (error) { values.push(error.code); }
values.push(require("./settings").settings);
import("selected")
  .catch(() => {})
  .then(() => report({ values, observed: descriptorInputs() }));
`,
  );
  fs.writeFileSync(
    at("tsconfig.json"),
    '{"compilerOptions":{"module":"commonjs"},"files":["settings.ts"]}',
  );
  let settings = "one";
  const configure = (value: string, imports: string = ""): void => {
    settings = value;
    fs.writeFileSync(
      at("settings.ts"),
      `${imports}export const settings = "${value}";\n`,
    );
    compiler.settle();
  };
  configure("one");
  // Preloaded before the runtime, so the runtime sees what it selected.
  fs.writeFileSync(
    at("selects.cjs"),
    `require("node:module").registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "selected"
      ? { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(at("absent.cjs")).href)} }
      : next(specifier, context),
});
`,
  );
  const evaluate = async (
    out: string | undefined,
    nodeOptions?: string,
  ): Promise<{ complete: boolean; lines: string[] }> => {
    const { code, error, reports } = await AuthoredProgram.run(
      root,
      {
        args: [at("evaluator.cjs"), JSON.stringify(members)],
        command: process.execPath,
        options: {
          env: {
            ...process.env,
            TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE: "0",
            TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT: out,
            TTSC_PLUGIN_DESCRIPTOR_LOAD: "1",
          },
        },
      },
      nodeOptions,
    );
    assert.equal(code, 0, String(error));
    const [{ observed, values }] = reports as [
      {
        observed: { complete: boolean; lines: string[] };
        values: unknown[];
      },
    ];
    // Whatever becomes of the report, the descriptor gets its modules.
    assert.deepEqual(values, [0, 1, 2, 3, 4, "MODULE_NOT_FOUND", settings]);
    return observed;
  };

  // 1. Both channels hold the same lines.
  const whole = await evaluate(at("inputs.ndjson"));
  assert.equal(whole.complete, true);
  assert.equal(
    fs.readFileSync(at("inputs.ndjson"), "utf8"),
    whole.lines.join(""),
  );
  const records = (observed: { lines: string[] }) =>
    observed.lines.map(
      (line) => JSON.parse(line) as { resolved?: string; unstable?: boolean },
    );
  const resolved = records(whole).map((record) => record.resolved);
  assert.deepEqual(
    [...new Set(resolved.filter((file) => members.includes(file!)))],
    members,
  );
  assert.ok(resolved.includes(at("settings.ts")));
  assert.ok(!records(whole).some((record) => record.unstable));

  // 2 and 3. A report that is not whole says so. The next evaluation compiles
  // an edited source again, although no run tells it of the edit.
  configure("two");
  assert.equal((await evaluate(root)).complete, false, "a refused file");
  assert.equal((await evaluate(undefined)).complete, false, "no file");
  const selects = `--require "${at("selects.cjs").replace(/\\/g, "/")}"`;
  const selected = await evaluate(at("selected.ndjson"), selects);
  assert.deepEqual(
    records(selected)
      .filter((record) => record.resolved === at("absent.cjs"))
      .map((record) => record.unstable),
    [true],
    "a selected file that is not there proves nothing",
  );

  // 4. The compiler's output names the content of each import it read, as an
  // inlined `const enum` does. An import of a type leaves nothing in it, so a
  // descriptor that imports only types keeps its answer.
  fs.writeFileSync(at("kind.ts"), 'export type Kind = "one";\n');
  fs.writeFileSync(at("word.ts"), 'export const word = "one";\n');
  for (const [dependency, complete] of [
    ['import { sep } from "node:path";', true],
    ['import type { Kind } from "./kind";', true],
    ['import { word } from "./word";', false],
  ] as const) {
    configure("three", `${dependency}\n`);
    assert.equal(
      (await evaluate(at("emits.ndjson"))).complete,
      complete,
      dependency,
    );
  }
}
