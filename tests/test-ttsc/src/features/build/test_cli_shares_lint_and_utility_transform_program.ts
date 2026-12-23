import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { COMPILER_OPTIONS } from "../../../../../packages/ttsc/src/flags/COMPILER_OPTIONS";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a CLI check prepares one command for lint and a linked
 * transform. A different compiler input requires separate checks.
 *
 * 1. Give the planner an admitted check and its linked transform host.
 * 2. Verify command order, lint arguments and one output projection.
 * 3. Exercise every pinned compiler spelling and alias at the forwarding boundary.
 * 4. Vary the command, compiler options and incremental state.
 * 5. Plan an executable host alone and beside a linked transform, without each
 *    capability that delegated projects need, and with a check it does not
 *    link.
 *
 * @evidence contracts/testing.md#behavioral-verification The CLI planner chooses the host and builds the command, linked registrations and compiler arguments. The output getter counts destination projections.
 * @evidence contracts/testing.md#independent-expectations The native protocol puts transforms before the check. Authored argv and file paths specify forwarding order and the separate lint options.
 * @evidence contracts/testing.md#distinguishing-cases A shared state file permits one check. A separate recovery file, a build-only flag, a write command or a missing registration prevents sharing. A linked and an executable host differ in where their entries travel, and one missing capability refuses delegated projects alone.
 * @evidence contracts/testing.md#execution-ownership This test-ttsc unit prepares descriptors without loading plugins or launching a compiler. TestUtilityTransformRunsLinkedChecksBeforeApply covers both native commands in process.
 */
export function test_cli_shares_lint_and_utility_transform_program(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["index.ts"]}',
      "index.ts": "export var answer = 42;\n",
    }),
  );
  const context = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    binary: process.execPath,
  });
  const check: ITtscLoadedNativePlugin = {
    name: "lint",
    stage: "check",
    kind: "executable",
    binary: process.execPath,
    source: path.join(root, "lint"),
    config: { transform: "@ttsc/lint" },
    capabilities: { threadingArgs: true, diagnosticsTiming: true },
    linkedCheck: true,
  };
  const transform: ITtscLoadedNativePlugin = {
    name: "strip",
    stage: "transform",
    kind: "linked",
    binary: process.execPath,
    source: path.join(root, "strip"),
    config: { transform: "@ttsc/strip" },
    capabilities: { preservesCheckSources: true },
  };
  const execution = { ...context, nativePlugins: [check, transform] };
  const outDir = path.join(root, "private output");
  const state = path.join(root, "state");
  let projections = 0;
  const destinations = {
    get outDir() {
      ++projections;
      return outDir;
    },
    declarationDir: null,
    outFile: null,
    tsBuildInfoFile: state,
    diagnosticsTsBuildInfoFile: state,
  };
  const plan = BuildExecution.planSharedNativeCheck(
    {
      emit: false,
      checkers: 2,
      passthrough: ["--strict", "--target", "es2022"],
      privateOutputDestinations: destinations,
    },
    execution,
  );
  assert.ok(plan);
  assert.equal(plan.host, transform);
  const config = "--tsconfig=" + path.join(root, "tsconfig.json");
  const cwd = "--cwd=" + root;
  assert.deepEqual(plan.args, [
    "check",
    config,
    "--plugins-json=" + plan.manifest,
    cwd,
  ]);
  assert.deepEqual(JSON.parse(plan.manifest), [
    { name: "strip", stage: "transform", config: transform.config },
    { name: "lint", stage: "check", config: check.config },
  ]);
  assert.equal(plan.options.env.TTSC_LINKED_CHECK_DIAGNOSTICS, "1");
  assert.deepEqual(JSON.parse(plan.options.env.TTSC_LINKED_LINT_ARGS!), [
    config,
    cwd,
    "--checkers=2",
  ]);
  assert.deepEqual(JSON.parse(plan.tsgoArgs!), [
    "--strict",
    "--target",
    "es2022",
    "--outDir",
    outDir,
    "--declarationDir",
    "null",
    "--outFile",
    "null",
    "--tsBuildInfoFile",
    state,
  ]);
  assert.equal(projections, 1);
  const ledger = new TestFailureLedger();
  // The planner receives tokens after launcher selection. Resetting an
  // option with null exercises every kind without inventing enum values.
  for (const [spelling, option] of COMPILER_OPTIONS) {
    const flag = (spelling.length === 1 ? "-" : "--") + spelling;
    const timing =
      option.name === "diagnostics" || option.name === "extendedDiagnostics";
    const values =
      option.kind === "boolean" && !option.configOnly
        ? [[], ["false"], ["true"], ["null"]]
        : [["null"]];
    for (const value of values) {
      const passthrough = [flag, ...value];
      ledger.row(passthrough.join(" "), () => {
        const shared = BuildExecution.planSharedNativeCheck(
          { emit: false, passthrough },
          execution,
        );
        const enabled = value.length === 0 || value[0] === "true";
        if (timing && enabled) assert.equal(shared, undefined);
        else {
          assert.ok(shared);
          assert.equal(
            shared.tsgoArgs,
            timing ? undefined : JSON.stringify(passthrough),
          );
        }
      });
    }
  }
  const terminal = BuildExecution.planSharedNativeCheck(
    { emit: false, programChecked: true, passthrough: ["--showConfig"] },
    execution,
  );
  assert.equal(terminal?.tsgoArgs, '["--showConfig"]');
  const separate: RunBuildOptions[] = [
    { emit: true },
    { fix: true },
    { format: true },
    { forceRuntimeSourceMap: "inline" },
    { forceRuntimeSourceMap: "external" },
    { programChecked: true },
    { skipDiagnosticsCheck: true },
    {
      privateOutputDestinations: {
        ...destinations,
        diagnosticsTsBuildInfoFile: path.join(root, "check"),
      },
    },
  ];
  for (const options of separate)
    ledger.row(`apart: ${JSON.stringify(options)}`, () =>
      assert.equal(
        BuildExecution.planSharedNativeCheck(
          { emit: false, ...options },
          execution,
        ),
        undefined,
      ),
    );
  for (const plugin of [check, transform])
    ledger.row(`${plugin.name} alone`, () =>
      assert.equal(
        BuildExecution.planSharedNativeCheck(
          { emit: false },
          { ...context, nativePlugins: [plugin] },
        ),
        undefined,
      ),
    );

  // An executable host reads every transform from its command. Only linked
  // registrations travel in the environment, in the order they initialize.
  const executable: ITtscLoadedNativePlugin = {
    name: "host",
    stage: "transform",
    kind: "executable",
    binary: path.join(root, "host-binary"),
    source: path.join(root, "host"),
    config: { transform: "host" },
    capabilities: { checkObservations: true, workspaceProjectChecks: true },
  };
  const delegating: ITtscLoadedNativePlugin = {
    ...check,
    capabilities: { ...check.capabilities, ...executable.capabilities },
  };
  const delegated = (
    nativePlugins: ITtscLoadedNativePlugin[],
    workspace = true,
  ) =>
    BuildExecution.planSharedNativeCheck(
      {
        emit: false,
        ...(workspace
          ? {
              checkWorkspaceProjects: () => ({
                diagnostics: [],
                status: 0,
                stderr: "",
                stdout: "",
              }),
            }
          : {}),
      },
      { ...context, nativePlugins },
    );
  const entries = (plugins: ITtscLoadedNativePlugin[]) =>
    plugins.map(({ name, stage, config }) => ({ name, stage, config }));
  for (const linked of [[], [transform]])
    ledger.row(`an executable host and ${linked.length} linked`, () => {
      const shared = delegated([delegating, executable, ...linked]);
      assert.ok(shared);
      assert.equal(shared.host, executable);
      assert.equal(shared.workspaceProjects, true);
      assert.deepEqual(
        JSON.parse(shared.manifest),
        entries([executable, ...linked]),
      );
      assert.deepEqual(
        JSON.parse(shared.linked),
        entries([...linked, delegating]),
      );
    });
  // Delegated projects need both capabilities of the host.
  for (const capabilities of [
    { checkObservations: true as const },
    { workspaceProjectChecks: true as const },
  ])
    ledger.row(`a host with ${Object.keys(capabilities)} alone`, () => {
      const partial = { ...executable, capabilities };
      assert.equal(delegated([delegating, partial]), undefined);
      assert.ok(delegated([delegating, partial], false));
    });
  ledger.row("a check its host does not link keeps its own command", () =>
    assert.equal(
      delegated([{ ...delegating, linkedCheck: undefined }, executable], false),
      undefined,
    ),
  );
  ledger.throwIfFailed("shared checks");
}
