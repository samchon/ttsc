import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { GoSourceInputs } from "../../../../../packages/ttsc/src/plugin/internal/source/GoSourceInputs";
import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { GoWorkspaceEnvironment } from "../../../../../packages/ttsc/src/plugin/internal/source/GoWorkspaceEnvironment";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a Go environment is proven by nothing that moved, failed or could
 * not be read while Go answered.
 *
 * An answer kept with a wrong proof builds every later plugin with a toolchain
 * that did not give it, and nothing reports that.
 *
 * 1. Let the question for the launcher's own version fail in each way: the answer
 *    is not the launcher's own.
 * 2. Replace the launcher while it answers: the witness no longer holds, and no
 *    further question is asked about the old one.
 * 3. Fail the selection of a toolchain while a load wants to recover: name the
 *    settings file only if the launcher does. Project what is reported.
 * 4. Observe the folders Go may take as its own: a missing one, one behind PWD,
 *    and one whose name is no text.
 * 5. Find a tool and an SDK through a parent component as the system does.
 *
 * @evidence contracts/testing.md#behavioral-verification GoEnvironmentReading, GoToolResolution, GoSourceInputs and GoWorkspaceEnvironment run over tool files, links and folders on disk.
 * @evidence contracts/testing.md#independent-expectations Every answer is authored, and the verdict of each row follows from what the row moves or withholds.
 * @evidence contracts/testing.md#distinguishing-cases Each refused row has a twin that differs in one fact: an answered version question, a launcher that stands still, a named settings file, PWD of another folder, and a path without a parent component.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder that passes its variables in. `AuthoredGoTool` answers for Go, so no process starts.
 */
export function test_go_environment_readings_refuse_what_they_cannot_prove(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-refused-"));
  const module = path.join(root, "module");
  const elsewhere = path.join(root, "elsewhere");
  for (const directory of [module, elsewhere]) fs.mkdirSync(directory);
  fs.writeFileSync(path.join(module, "go.mod"), "module example.com/m\n");
  const env: NodeJS.ProcessEnv = { GOENV: "off" };
  let tools = 0;
  /** Read with a tool of its own, whose answers no earlier row has kept. */
  const read = (
    reply: (
      query: answerCommands.ICommand,
      go: AuthoredGoTool,
    ) => answerCommands.IReply | undefined,
    witnessed: boolean = false,
  ) => {
    const go = new AuthoredGoTool(path.join(root, `sdk-${++tools}`));
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    if (witnessed) PluginBuildEnvironmentWitness.add(witness, go.binary);
    go.reply = (query) => reply(query, go);
    const { commands, value } = go.record(() =>
      GoEnvironmentReading.read(go.binary, module, env, [], witness),
    );
    return { asked: commands.length, go, value, witness };
  };
  /** Whether this asks the launcher alone, without a delegation. */
  const own = (query: answerCommands.ICommand): boolean =>
    query.args.join(" ") === "env -json GOVERSION";

  // 1. The launcher's own version.
  for (const [name, answer, local] of [
    ["answered", undefined, true],
    ["failed", { status: 1 }, false],
    ["not started", { error: new Error("ENOENT") }, false],
    ["empty", { stdout: '{"GOVERSION":""}' }, false],
    ["absent", { stdout: "{}" }, false],
    ["no JSON", { stdout: "go1.27.0\n" }, false],
  ] as const)
    assert.equal(
      read((query) => (own(query) ? answer : undefined)).value?.local,
      local,
      name,
    );

  // 2. A launcher that is replaced while it answers.
  const replace = (go: AuthoredGoTool): undefined =>
    void AuthoredGoTool.install(go.sdk, "another authored go");
  let replaced = false;
  const between = read((query, go) =>
    own(query) && !replaced ? ((replaced = true), replace(go)) : undefined,
  );
  assert.equal(replaced, true);
  assert.equal(PluginBuildEnvironmentWitness.holds(between.witness), false);
  assert.equal(
    PluginBuildEnvironmentWitness.hasToolchainProof(between.witness),
    false,
    "two answers of two tools",
  );
  const first = read((_, go) => replace(go), true);
  assert.deepEqual([first.asked, first.value?.local], [1, false]);
  assert.equal(PluginBuildEnvironmentWitness.holds(first.witness), false);
  if (process.platform !== "win32") {
    // JSON shows U+FFFD for a byte that is not UTF-8, and for itself.
    const spelled = `${root}/sdk-\ufffd`;
    for (const moves of [false, true]) {
      const lossy = read((query, go) => {
        if (query.args[1] === "GOROOT") return { stdout: `${spelled}\n` };
        if (moves) replace(go);
        return {
          stdout: JSON.stringify({ GOROOT: spelled, GOVERSION: "go1.28.0" }),
        };
      }, true);
      assert.equal(lossy.value?.values.GOROOT, moves ? undefined : spelled);
      if (moves) assert.equal(lossy.asked, 1);
    }
  }

  // 3. A selection that fails.
  const settings = path.join(root, "settings");
  const relative: NodeJS.ProcessEnv = { APPDATA: "home", HOME: "home" };
  for (const [name, answer, named] of [
    ["named", { stdout: JSON.stringify({ GOENV: settings }) }, true],
    ["failed", { status: 1 }, false],
    ["disabled", { stdout: '{"GOENV":"off"}' }, false],
    ["empty", { stdout: '{"GOENV":""}' }, false],
    ["no JSON", { stdout: "" }, false],
  ] as const) {
    const go = new AuthoredGoTool(path.join(root, `sdk-${++tools}`));
    go.reply = ({ args }) =>
      args.join(" ") === "env -json GOENV" ? answer : { status: 1 };
    const told: string[] = [];
    const observe = <T>(step: () => T): T =>
      GoEnvironmentReading.withRecoveryObservations(
        (witness) => void told.push(...witness.keys()),
        () => go.run(step),
      );
    assert.equal(
      observe(() =>
        GoEnvironmentReading.read(go.binary, module, relative, [], undefined),
      ),
      undefined,
      name,
    );
    assert.deepEqual(told.splice(0), named ? [settings] : [], name);
    observe(() =>
      GoEnvironmentReading.reportWorkspaceSettings(
        go.binary,
        module,
        relative,
        undefined,
        undefined,
        (witness) => witness,
      ),
    );
    assert.deepEqual(told, named ? [settings] : [], name);
  }
  const native: PluginBuildEnvironmentWitness.Record = new Map();
  PluginBuildEnvironmentWitness.add(native, settings);
  const projected: string[] = [];
  const report = (): void =>
    GoEnvironmentReading.withRecoveryProjection(
      (witness) => new Map([...witness].map(([, state]) => ["kept", state])),
      () => GoEnvironmentReading.reportRecovery(native, module),
    );
  report();
  GoEnvironmentReading.withRecoveryObservations(
    (witness) => void projected.push(...witness.keys()),
    report,
  );
  assert.deepEqual(projected, ["kept"], "only a load that recovers is told");
  // The generated workspace is gone when the watcher looks.
  const workspace = new AuthoredGoTool(path.join(root, "sdk-workspace"));
  const outside: string[] = [];
  GoEnvironmentReading.withRecoveryObservations(
    (witness) => void outside.push(...witness.keys()),
    () =>
      workspace.run(() =>
        GoWorkspaceEnvironment.observe({
          directory: module,
          env: { GOENV: "settings", GOTOOLCHAIN: "local" },
          goBinary: workspace.binary,
          projectRoot: root,
        }),
      ),
  );
  assert.ok(outside.includes(workspace.binary));
  assert.deepEqual(
    outside.filter((key) => key.includes(module)),
    [],
  );

  // 4. The folders Go may take as its own.
  const locate = (cwd: string, variables: NodeJS.ProcessEnv = env) => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    GoEnvironmentReading.witnessToolchain(
      workspace.binary,
      cwd,
      variables,
      witness,
    );
    return witness;
  };
  const proven = (witness: PluginBuildEnvironmentWitness.Record): boolean =>
    PluginBuildEnvironmentWitness.hasToolchainProof(witness);
  assert.equal(proven(locate(module)), true);
  assert.equal(proven(locate(path.join(root, "gone"))), false);

  // 5. A parent component is resolved by the system, not by the text.
  assert.equal(GoSourceInputs.inferGoRoot(workspace.binary), workspace.sdk);
  assert.equal(
    GoSourceInputs.inferGoRoot(path.basename(workspace.binary)),
    null,
  );
  if (process.platform === "win32") return;
  const alias = path.join(root, "alias");
  fs.symlinkSync(module, alias);
  assert.equal(
    locate(module, { ...env, PWD: alias }).has(path.join(alias, "go.mod")),
    true,
  );
  assert.equal(
    locate(module, { ...env, PWD: elsewhere }).has(
      path.join(elsewhere, "go.mod"),
    ),
    false,
    "PWD that names another folder is not Go's",
  );
  assert.equal(
    GoSourceInputs.inferGoRoot(`${workspace.sdk}/src/../bin/go`),
    null,
  );
  const tool = path.join(elsewhere, "authored-tool");
  fs.writeFileSync(tool, "tool", { mode: 0o755 });
  fs.mkdirSync(path.join(elsewhere, "deep"));
  fs.symlinkSync(path.join(elsewhere, "deep"), path.join(root, "link"));
  const find = (PATH: string): string =>
    GoToolResolution.resolveGoToolForBuild("authored-tool", { PATH }, module);
  assert.equal(find(`${root}/link/..`), tool);
  // Only Linux keeps a name that is no text.
  if (process.platform !== "linux") return;
  const raw = Buffer.from(`${root}/raw-\xff`, "latin1");
  fs.mkdirSync(raw);
  fs.writeFileSync(Buffer.concat([raw, Buffer.from("/authored-tool")]), "", {
    mode: 0o755,
  });
  const spelling = path.join(root, "spelling");
  fs.symlinkSync(raw, spelling);
  assert.equal(proven(locate(spelling)), false);
  assert.equal(
    find(`${root}/link/../../spelling`),
    `${root}/link/../../spelling/authored-tool`,
    "only the link reaches it",
  );
  // The cleanup of the folder spells its names as text.
  fs.unlinkSync(Buffer.concat([raw, Buffer.from("/authored-tool")]));
  fs.rmdirSync(raw);
}
