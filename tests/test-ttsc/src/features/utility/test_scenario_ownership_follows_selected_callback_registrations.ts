import assert from "node:assert/strict";
import path from "node:path";

import { inspectScenarioOwnership } from "../../../../utils/src/inspectScenarioOwnership";

/**
 * Verifies selected entry exports own only their reachable case declarations.
 *
 * 1. Prepare a batch, a reachable helper and an unreachable module.
 * 2. Exercise direct calls, reviewed callback arguments, invoked tuples and called
 *    members.
 * 3. Compare against the owner list excluding unused references and callers.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the same registration index as legacy E2E discovery with authored source bytes and actual TypeScript binding.
 * @evidence contracts/testing.md#independent-expectations Authored entry bodies identify their one called helper and tuple callback. Literal expected paths record which of the distinct files owns execution.
 * @evidence contracts/testing.md#distinguishing-cases Separates direct and callback registration from import-only references, ignored arguments, iteration without invocation, uncalled helpers, never-called class and object-literal methods versus a called method, a property-assigned arrow, a constructor run through new, and a called versus an unused binding destructured from a literal dynamic import, an unreachable module, literal dead branches and shadowed local names.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit entry discovers this export. The source map needs neither file effects nor native builds or child lifetimes.
 */
export function test_scenario_ownership_follows_selected_callback_registrations(): void {
  const file = (name: string) =>
    path.join(import.meta.dirname, "ownership-fixture", `${name}.ts`);
  const entries = ["batch_one", "batch_two"].map((name) => ({
    file: file(name),
    name,
  }));
  const names = [
    "case_direct",
    "case_worker",
    "test_tuple",
    "case_no_use",
    "case_dead_helper",
    "case_unreachable_module",
    "case_literal_dead_branch",
    "case_shadowed",
    "case_after_return",
    "case_ignored_argument",
    "case_invoked_argument",
    "case_iterated_only",
    "case_dormant_class_method",
    "case_dormant_object_method",
    "case_called_method",
    "case_constructed",
    "case_assigned_property",
    "case_dynamic_destructured",
    "case_dynamic_unused",
  ];
  const sources = new Map(
    names.map((name) => [file(name), `export function ${name}() {}`]),
  );
  sources.set(
    file("batch_one"),
    `
      import { execute } from "./reachable.js";
      import { case_no_use } from "./case_no_use";
      import { case_dead_helper } from "./case_dead_helper";
      import { case_literal_dead_branch } from "./case_literal_dead_branch";
      import { case_shadowed } from "./case_shadowed";
      import { case_after_return } from "./case_after_return";
      import { case_ignored_argument } from "./case_ignored_argument";
      import { case_invoked_argument } from "./case_invoked_argument";
      import { case_iterated_only } from "./case_iterated_only";
      import { case_dormant_class_method } from "./case_dormant_class_method";
      import { case_dormant_object_method } from "./case_dormant_object_method";
      import { case_called_method } from "./case_called_method";
      import { case_constructed } from "./case_constructed";
      import { case_assigned_property } from "./case_assigned_property";
      function ignore(value: unknown) { void value; }
      function invoke(callback: () => void) { callback(); }
      const unused = () => case_dead_helper();
      export async function batch_one() {
        const typeOnly: typeof case_no_use | undefined = undefined;
        void case_no_use;
        if (false) case_literal_dead_branch();
        {
          const case_shadowed = () => {};
          case_shadowed();
        }
        await execute();
        ignore(case_ignored_argument);
        invoke(case_invoked_argument);
        for (const item of [case_iterated_only]) void item;
        class Dormant { run() { case_dormant_class_method(); } }
        const dormant = { run() { case_dormant_object_method(); } };
        void Dormant;
        void dormant;
        const helpers = {
          run() { case_called_method(); },
          assigned: () => case_assigned_property(),
        };
        const { case_dynamic_destructured: dynamic } = await import(
          "./case_dynamic_destructured"
        );
        const { case_dynamic_unused } = await import("./case_dynamic_unused");
        void case_dynamic_unused;
        await dynamic();
        helpers.run();
        helpers.assigned();
        class Constructed { constructor() { case_constructed(); } }
        new Constructed();
        launch("node", [workerPath("./worker.js")]);
        return;
        case_after_return();
      }
    `,
  );
  sources.set(
    file("worker"),
    `
      import { helper } from "./case_worker";
      export function runWorker() { helper(); }
    `,
  );
  sources.set(file("case_worker"), "export function helper() {}");
  sources.set(
    file("reachable"),
    `
      import { case_direct as prepare } from "./case_direct";
      export const execute = () => prepare();
    `,
  );
  sources.set(
    file("batch_two"),
    `
      import { test_tuple } from "./test_tuple";
      const callbacks = [["name", test_tuple]] as const;
      export const batch_two = async () => {
        for (const [, callback] of callbacks) await callback();
      };
    `,
  );
  sources.set(
    file("unreachable"),
    `
      import { case_unreachable_module } from "./case_unreachable_module";
      export function unreachable() { case_unreachable_module(); }
    `,
  );
  const scenarios = new Set(names.map(file));
  const owners = inspectScenarioOwnership({
    sources,
    entries,
    scenarios,
    registrations: [
      { file: file("batch_one"), callee: "invoke", argument: 0 },
      { file: file("batch_one"), callee: "launch", argument: 1, worker: true },
    ],
    workers: new Map([
      ["./worker.js", { file: file("worker"), name: "runWorker" }],
    ]),
  });
  assert.deepEqual(
    [...owners].sort(([left], [right]) => left.localeCompare(right)),
    [
      [file("case_assigned_property"), ["batch_one"]],
      [file("case_called_method"), ["batch_one"]],
      [file("case_constructed"), ["batch_one"]],
      [file("case_direct"), ["batch_one"]],
      [file("case_dynamic_destructured"), ["batch_one"]],
      [file("case_invoked_argument"), ["batch_one"]],
      [file("case_worker"), ["batch_one"]],
      [file("test_tuple"), ["batch_two"]],
    ],
  );
  assert.throws(
    () =>
      inspectScenarioOwnership({
        sources,
        entries: [{ file: file("batch_one"), name: "renamed" }],
        scenarios,
      }),
    /Missing entry export renamed/,
  );
}
