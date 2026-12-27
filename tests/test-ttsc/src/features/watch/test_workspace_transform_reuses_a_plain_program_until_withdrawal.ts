import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies plain edits share one membership without hiding a new owner (#3530).
 *
 * 1. Edit one file at a time before another package exists. Count list reads.
 * 2. Add a package and lose the report. List again and repeat the edits.
 * 3. Import the package, withdraw the report and replace its source in place.
 *    Require the package config only while the source belongs to the Program.
 * 4. Check which new basenames require a plan and a config load (#3549).
 *
 * @evidence contracts/testing.md#behavioral-verification The plan, joining scan and compiler confirmation run over temporary sources. A proxy counts reads of reported paths.
 * @evidence contracts/testing.md#independent-expectations A fixed list needs at most one traversal for all edits. The workspace manifest and the authored import determine which config must load.
 * @evidence contracts/testing.md#distinguishing-cases An enclosed project, an equal report with a new identity, an omitted report and a withdrawal separate reuse from rediscovery. An alias changes both before and after planning.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. The fixture supplies reports and records listings and loads without starting a compiler or host.
 */
export function test_workspace_transform_reuses_a_plain_program_until_withdrawal(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": "{}",
      "src/main.ts": "export {};",
      "src/helper.ts": "export {};",
    }),
  );
  const entry = path.join(root, "src", "main.ts");
  const helper = path.join(root, "src", "helper.ts");
  const dep = path.join(root, "packages", "dep");
  const source = path.join(dep, "main.ts");
  const config = path.join(dep, "tsconfig.json");
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  let reads = 0;
  const reported = () =>
    new Proxy(Object.freeze([entry, helper]), {
      get(target, key, receiver) {
        if (key === "0" || key === "1") ++reads;
        return Reflect.get(target, key, receiver);
      },
    });
  const joining = new JoiningSourceScan();
  let listed = [entry, helper];
  const emit = (file?: string): string[] => {
    const steps: string[] = [];
    const changed = file === undefined ? undefined : [file];
    let scanned = false;
    const result = WatchInputPublication.run(
      WorkspaceTransformPlan.emit(
        {
          editedFiles: changed,
          onWorkspaceInputs: () => {},
          residentBuild: async () => assert.fail("no transforms"),
          residentPlanFile: () => assert.fail("no transform plan"),
          sourcesMayJoin: (files) => {
            scanned = true;
            return joining.joins({ changed, complete: true }, files);
          },
        },
        execution,
        [],
        {
          build: () => assert.fail("plain emit"),
          *load(tsconfig) {
            steps.push(tsconfig);
            return {
              descriptorReadsDeclared: true,
              discoveryInputsComplete: true,
              hostInputHashes: {},
              hostInputRealpaths: {},
              hostInputs: [],
              project: readProjectConfig({ tsconfig }),
            };
          },
          sources: () => {
            steps.push("list");
            return listed;
          },
        },
      ),
    );
    assert.equal(result, undefined);
    if (!scanned) joining.forget();
    return steps;
  };
  const confirm = (files: readonly string[] | undefined): void => {
    assert.equal(WorkspaceTransformPlan.confirm(execution, files), false);
  };
  const edit = (): void => {
    const report = reported();
    confirm(report);
    reads = 0;
    for (const file of [entry, helper, entry]) {
      fs.appendFileSync(file, "\n");
      assert.deepEqual(emit(file), []);
      confirm(report);
    }
    assert.ok(reads <= report.length, "plain edits reread the held Program");
  };

  assert.deepEqual(emit(), []);
  edit();

  fs.mkdirSync(dep, { recursive: true });
  fs.writeFileSync(path.join(dep, "package.json"), "{}");
  fs.writeFileSync(config, "{}");
  fs.writeFileSync(source, "export {};");
  assert.deepEqual(emit(entry), []);
  confirm(undefined);
  assert.deepEqual(emit(entry), ["list"]);
  edit();

  fs.writeFileSync(entry, 'import "../packages/dep/main";');
  listed = [entry, source];
  assert.deepEqual(emit(entry), ["list", config]);
  confirm([]);
  assert.deepEqual(emit(entry), ["list", config]);
  confirm(listed);
  fs.writeFileSync(entry, "export {};");
  listed[1] = helper;
  assert.deepEqual(emit(entry), []);
  confirm(listed);
  assert.deepEqual(emit(entry), []);
  listed[1] = source;
  assert.equal(WorkspaceTransformPlan.confirm(execution, listed), true);
  assert.deepEqual(emit(entry), [config]);

  for (const [name, executable] of [
    ["sheet.d.css.ts", false],
    ["Widget.D.ts", true],
    ["sheet.d.css.mts", true],
  ] as const) {
    const file = path.join(dep, name);
    fs.writeFileSync(file, "export {};");
    listed = [entry, file];
    assert.equal(
      WorkspaceTransformPlan.confirm(execution, listed),
      executable,
      `unexpected workspace membership for ${name}`,
    );
    assert.deepEqual(emit(entry), executable ? [config] : [], name);
  }
}
