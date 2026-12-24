import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import { normalizeBuildOutput } from "../../../../../packages/ttsc/src/compiler/internal/build/normalizeBuildOutput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies analysis preserves independent output and reports an identical
 * compiler diagnostic from the check and transform phases once.
 *
 * 1. Give the compiler a successful check result with a source warning.
 * 2. Answer the transform host's command with the same warning and a separate
 *    error: require one warning, one error, the host's status and its output.
 * 3. Answer it with success, a silent failure and a signal: the warning stays, and
 *    only a complete host counts as success.
 * 4. Require that no transform plugin means no command at all.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual analysis phase; the launch owner answers the host's command and, after a silent failure, the compiler's own check.
 * @evidence contracts/testing.md#independent-expectations Authored check and transform output share exactly one source report and define the transform's unique error and exit status independently.
 * @evidence contracts/testing.md#distinguishing-cases The same warning in two phases is reported once, while the transform's distinct error, stdout and failing exit remain; each other end of the host has its own row.
 * @evidence contracts/testing.md#execution-ownership One source unit in one temporary project; nothing starts.
 */
export function test_analysis_transform_keeps_one_copy_of_a_shared_diagnostic(): void {
  const warning = "main.ts:1:14 - warning TS6196: Unused declaration.\n";
  const error = "main.ts:2:19 - error TS2345: Invalid transform argument.\n";
  const root = fs.realpathSync.native(
    TestProject.createProject({
      "main.ts": "export const x = 1;\nexport const y = 2;\n",
      "tsconfig.json": JSON.stringify({ files: ["main.ts"] }),
      host: "",
      node: "",
      tsc: "",
    }),
  );
  const host = path.join(root, "host");
  const compiler = path.join(root, "tsc");
  // Every analysis reads its Node whole, so a small file stands for it.
  const node = path.join(root, "node");
  const analyze = (reply: answerCommands.IReply | undefined) => {
    const options = {
      binary: compiler,
      cwd: root,
      emit: false,
      env: { TTSC_NODE_BINARY: node },
      plugins: false as const,
    };
    const execution = BuildExecution.resolveExecutionContext(options);
    const commands: answerCommands.ICommand[] = [];
    const result = answerCommands(
      (command) => {
        commands.push(command);
        return command.binary === host ? reply! : {};
      },
      () =>
        BuildExecution.runAnalysisTransformHosts(
          options,
          {
            ...execution,
            nativePlugins:
              reply === undefined
                ? []
                : [
                    {
                      binary: host,
                      config: { transform: "probe" },
                      kind: "executable",
                      source: root,
                      stage: "transform",
                    },
                  ],
          },
          normalizeBuildOutput(
            { status: 0, stderr: warning, stdout: "" },
            root,
          ),
          BuildTiming.createBuildTiming(options),
        ),
      () => AuthoredDescriptorEvaluator.runtime(node),
    );
    return { binaries: commands.map(({ binary }) => binary), commands, result };
  };

  const shared = analyze({
    status: 3,
    stderr: warning + error,
    stdout: "transform output\n",
  });
  assert.ok(shared.result);
  assert.equal(shared.commands[0]!.binary, host);
  assert.equal(shared.commands[0]!.args[0], "check", "nothing is emitted");
  assert.equal(shared.commands[0]!.cwd, root);
  assert.equal(shared.result.status, 3);
  assert.deepEqual(
    shared.result.diagnostics.map(({ code }) => code),
    [6196, 2345],
  );
  assert.equal(shared.result.stderr, warning + error);
  assert.equal(shared.result.stdout, "transform output\n");

  const passed = analyze({ stderr: warning });
  assert.deepEqual(passed.binaries, [host]);
  assert.equal(passed.result!.status, 0);
  assert.equal(passed.result!.stderr, warning);

  // A failure without the host's receipt is checked by the compiler, whose
  // clean answer does not turn it into a success.
  const ledger = new TestFailureLedger();
  for (const reply of [{ status: 1 }, { signal: "SIGKILL" }] as const)
    ledger.row(`a host that ends with ${JSON.stringify(reply)}`, () => {
      const failed = analyze(reply);
      assert.deepEqual(failed.binaries, [host, compiler]);
      assert.equal(failed.result!.status, 1);
      assert.match(failed.result!.stderr, /TS6196/);
    });
  ledger.throwIfFailed("a failed host counted as success");

  const none = analyze(undefined);
  assert.equal(none.result, undefined);
  assert.deepEqual(none.commands, []);
}
