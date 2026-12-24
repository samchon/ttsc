import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredProgram } from "../../internal/AuthoredProgram";

/**
 * Verifies that a descriptor evaluation reports each module it loaded, in one
 * order on both of its channels, and calls itself incomplete when it could
 * not.
 *
 * The plugin loader reuses a descriptor's answer while its reported inputs
 * stand. A lost line, or a report that claims to be whole without its file,
 * keeps an answer whose module has changed (samchon/ttsc#2350).
 *
 * 1. Load several modules and a TypeScript one, which imports a built-in module
 *    and a type, under the real hooks and one that selects a file that is not
 *    there. Compare the report file with the snapshot the evaluator returns:
 *    the report is complete, names the configs that chose the emit, and of the
 *    project only the absent file is unstable in it. Above the project only the
 *    request that the hook answered may lose its proof.
 * 2. Edit the TypeScript module, and give a directory as the report file, then
 *    none: the modules still run, and the edited one is new. An entry that
 *    arrives in the project and one beside it cost the last one no proof
 *    (samchon/ttsc#2897).
 * 3. Run a source whose emit holds what the compiler read from another file: the
 *    evaluation is incomplete.
 *
 * @evidence contracts/testing.md#behavioral-verification The real hooks, recorder and report run under Node's module loader in a thread and write a real file.
 * @evidence contracts/testing.md#independent-expectations The module list is authored, each member names its own index, and the order is that of the requests.
 * @evidence contracts/testing.md#distinguishing-cases One written report against a refused, a missing and an unproved one; a lookup that finds nothing stays an ordinary, complete observation, and so do entries that nothing read.
 * @evidence contracts/testing.md#execution-ownership One unit owns the project; each evaluator thread has ended when its result is read, and no process starts.
 */
export async function test_descriptor_evaluations_report_every_input_in_order(): Promise<void> {
  const outside = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-report-"),
  );
  const root = path.join(outside, "project");
  fs.mkdirSync(root);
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
const [members, crowded] = process.argv.slice(2).map((text) => JSON.parse(text));
for (const file of members) {
  values.push(require(file));
  for (const directory of crowded)
    require("node:fs").writeFileSync(directory + "/passing.txt", "");
}
try { require("./nowhere.cjs"); } catch (error) { values.push(error.code); }
values.push(require("./source/settings").settings);
import("selected")
  .catch(() => {})
  .then(() => report({ values, observed: descriptorInputs() }));
`,
  );
  // What a resolver of the program's own answered needs directories that stood
  // still, so all that an evaluation writes lies in folders that exist.
  for (const folder of ["node_modules/.cache/ttsc", "reports", "source"])
    fs.mkdirSync(at(folder), { recursive: true });
  fs.writeFileSync(
    at("base.json"),
    '{"compilerOptions":{"module":"commonjs"}}',
  );
  fs.writeFileSync(
    at("tsconfig.json"),
    '{"extends":"./base.json","files":["source/settings.ts"]}',
  );
  let settings = "one";
  const configure = (value: string, imports: string = ""): void => {
    settings = value;
    fs.writeFileSync(
      at("source/settings.ts"),
      `${imports}export const settings = "${value}";\n`,
    );
    compiler.settle();
  };
  // Neither import leaves anything of another file in the output, so a
  // descriptor that has only such imports keeps its answer.
  fs.writeFileSync(at("source/kind.ts"), 'export type Kind = "one";\n');
  configure(
    "one",
    'import { sep } from "node:path";\nimport type { Kind } from "./kind";\n',
  );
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
    crowded: string[] = [],
  ): Promise<{ complete: boolean; lines: string[] }> => {
    const { code, error, reports } = await AuthoredProgram.run(
      root,
      {
        args: [
          at("evaluator.cjs"),
          JSON.stringify(members),
          JSON.stringify(crowded),
        ],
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
  const selects = `--require "${at("selects.cjs").replace(/\\/g, "/")}"`;
  const whole = await evaluate(at("reports/inputs.ndjson"), selects);
  assert.equal(whole.complete, true);
  assert.equal(
    fs.readFileSync(at("reports/inputs.ndjson"), "utf8"),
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
  // The source was compiled under a config, its base, and the absence of a
  // nearer one, so each of them moves the answer too.
  for (const file of [
    "source/settings.ts",
    "source/tsconfig.json",
    "tsconfig.json",
    "base.json",
  ])
    assert.ok(resolved.includes(at(file)), file);
  // The hook answers outside the search for "selected", so what that search did
  // not find proves nothing below a directory that moved while it was asked or
  // just before. The system's temporary directory, where the project lies, can
  // move at any moment.
  const unstable = records(whole)
    .filter((record) => record.unstable)
    .map((record) => record.resolved!);
  const inProject = (file: string): boolean => file.startsWith(root + path.sep);
  assert.deepEqual(
    unstable.filter(inProject),
    [at("absent.cjs")],
    "only a selected file that is not there proves nothing",
  );
  assert.deepEqual(
    unstable.filter(
      (file) => !inProject(file) && !/[\\/]selected(?:[\\/.]|$)/.test(file),
    ),
    [],
    "no other request loses its proof",
  );

  // 2. A report that is not whole says so. The next evaluation compiles an
  // edited source again, although no run tells it of the edit.
  configure("two");
  const refused = await evaluate(root);
  assert.equal(refused.complete, false, "a refused file");
  assert.ok(
    !records(refused).some((record) => record.unstable),
    "a lookup that finds nothing is an ordinary observation",
  );
  // Both entries together move the stamps that a rename of the project moves.
  const crowd = await evaluate(undefined, undefined, [root, outside]);
  assert.equal(crowd.complete, false, "no file");
  assert.deepEqual(
    records(crowd)
      .filter((record) => record.unstable)
      .map((record) => record.resolved),
    [],
    "entries that nothing read cost no proof",
  );

  // 3. The compiler's output names the content of each import it read, as an
  // inlined `const enum` does.
  fs.writeFileSync(at("source/word.ts"), 'export const word = "one";\n');
  configure("three", 'import { word } from "./word";\n');
  assert.equal((await evaluate(at("reports/emits.ndjson"))).complete, false);
}
