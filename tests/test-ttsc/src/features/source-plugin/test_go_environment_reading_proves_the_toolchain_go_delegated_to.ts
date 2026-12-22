import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { GoToolResolution } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolResolution";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a Go environment answered by another toolchain is kept only with
 * proof of the lookup that found that toolchain.
 *
 * With `GOTOOLCHAIN` the launcher hands the command to a version it finds on
 * `PATH`. A record that witnesses the launcher alone would survive another copy
 * appearing earlier on `PATH`, and keep building with the previous one.
 *
 * 1. Record an answer of a delegated toolchain, in another SDK and in the
 *    launcher's own; then let an earlier `PATH` candidate appear. Only an
 *    answer served without Go lends its observations to the caller.
 * 2. Give a second answer that names another version.
 * 3. Look the launcher itself up through `PATH`.
 * 4. On POSIX, report a GOROOT whose bytes JSON cannot carry.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls GoEnvironmentReading.recorded with a fresh record store per call and GoToolResolution.resolveGoToolForBuild with a witness, over tool files on disk.
 * @evidence contracts/testing.md#independent-expectations The selected SDK, version and PATH order are authored; whether Go is asked and whether a witness holds are literals that follow from them.
 * @evidence contracts/testing.md#distinguishing-cases A delegated against a launcher-local answer, agreeing against disagreeing answers, an absent, a non-executable and an executable earlier candidate, and a confirmed against an unconfirmed GOROOT spelling.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers as the selected version. It passes the variables in.
 */
export function test_go_environment_reading_proves_the_toolchain_go_delegated_to(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-select-"));
  const module = path.join(root, "module");
  const early = path.join(root, "early");
  const late = path.join(root, "late");
  for (const directory of [module, early, late]) fs.mkdirSync(directory);
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const other = path.join(root, "other");
  AuthoredGoTool.install(other);
  AuthoredGoTool.settle();

  const extension = process.platform === "win32" ? ".exe" : "";
  const env: NodeJS.ProcessEnv = {
    GOENV: "off",
    PATH: [early, late].join(path.delimiter),
    PATHEXT: ".EXE",
  };
  let selected = { GOROOT: go.sdk, GOVERSION: "go1.27.0" };
  // The launcher drops GOROOT for a version it found on PATH, so the selected
  // toolchain reports its own.
  const delegate = (query: answerCommands.ICommand) => {
    if (SidecarEnvironment.read(query.env, "GOTOOLCHAIN") === "local")
      return undefined;
    const { GOROOT: _, ...rest } = query.env;
    const reply = JSON.parse(
      go.answer({ ...query, env: rest }).stdout as string,
    );
    return { stdout: JSON.stringify({ ...reply, ...selected }) };
  };
  const ask = () => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const readings = new Map<string, string>();
    const { commands, value } = go.record(() =>
      GoEnvironmentReading.recorded(
        go.binary,
        module,
        env,
        ["GOFLAGS"],
        witness,
        PluginContentIdentities.open({
          projectRoot: root,
          cacheDir: path.join(root, "cache"),
          env,
        }),
        undefined,
        undefined,
        readings,
      ),
    );
    const asked = commands.length !== 0;
    // What was seen before Go ran says nothing about the time after it.
    assert.deepEqual([...readings.keys()], asked ? [] : [...witness.keys()]);
    return { asked, value, witness };
  };

  // 1. The candidates of the selected version belong to the answer.
  for (const [index, sdk] of [other, go.sdk].entries()) {
    go.reply = delegate;
    selected = { GOROOT: sdk, GOVERSION: `go1.28.${index}` };
    const candidate = path.join(early, selected.GOVERSION + extension);
    // The records of the previous selection must not answer for this one.
    fs.writeFileSync(path.join(module, "go.mod"), `module m\n\ngo 1.2${index}`);
    fs.utimesSync(path.join(module, "go.mod"), index + 1, index + 1);
    const answer = ask();
    assert.equal(answer.asked, true);
    assert.equal(answer.value?.GOROOT, sdk);
    assert.equal(answer.value?.GOVERSION, selected.GOVERSION);
    assert.equal(PluginBuildEnvironmentWitness.reusable(answer.witness), true);
    assert.equal(ask().asked, false);
    fs.writeFileSync(candidate, "earlier");
    assert.equal(PluginBuildEnvironmentWitness.holds(answer.witness), false);
    assert.equal(ask().asked, true);
  }

  // 2. Two answers that disagree prove neither.
  let answers = 0;
  go.reply = (query) => {
    selected = { GOROOT: other, GOVERSION: `go1.29.${answers++}` };
    return delegate(query);
  };
  fs.unlinkSync(path.join(module, "go.mod"));
  assert.equal(PluginBuildEnvironmentWitness.reusable(ask().witness), false);
  assert.equal(ask().asked, true);

  // The launcher's own answer does not depend on the search.
  selected = { GOROOT: go.sdk, GOVERSION: "go1.27.0" };
  go.reply = delegate;
  const local = ask();
  assert.equal(PluginBuildEnvironmentWitness.reusable(local.witness), true);
  assert.equal(
    local.witness.has(path.join(early, `go1.27.0${extension}`)),
    false,
  );

  // 3. The launcher is found through PATH under the same rule.
  const name = "authored-launcher";
  const launcher = path.join(late, name + extension);
  const earlier = path.join(early, name + extension);
  fs.writeFileSync(launcher, "late");
  fs.chmodSync(launcher, 0o755);
  const locate = () => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const file = GoToolResolution.resolveGoToolForBuild(
      name,
      env,
      module,
      witness,
    );
    return { file, witness };
  };
  let found = locate();
  assert.equal(found.file, launcher);
  assert.equal(PluginBuildEnvironmentWitness.holds(found.witness), true);
  fs.writeFileSync(earlier, "early");
  assert.equal(PluginBuildEnvironmentWitness.holds(found.witness), false);
  if (process.platform !== "win32") {
    fs.chmodSync(earlier, 0o644);
    found = locate();
    assert.equal(found.file, launcher, "a file that cannot run shadows none");
    fs.chmodSync(earlier, 0o755);
    assert.equal(PluginBuildEnvironmentWitness.holds(found.witness), false);
  }
  assert.equal(locate().file, earlier);

  // 4. JSON shows U+FFFD for a byte that is not UTF-8, and for U+FFFD itself.
  if (process.platform === "win32") return;
  const spelled = `${root}/sdk-\ufffd`;
  for (const [bytes, confirmed] of [
    [Buffer.from(`${spelled}\n`), true],
    [Buffer.from(`${root}/sdk-\xff\n`, "latin1"), false],
  ] as const) {
    selected = { GOROOT: spelled, GOVERSION: "go1.27.0" };
    go.reply = (query) =>
      query.args[1] === "GOROOT" ? { stdout: bytes } : delegate(query);
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const reading = go.run(() =>
      GoEnvironmentReading.read(go.binary, module, env, [], witness),
    );
    assert.equal(reading?.values.GOROOT, confirmed ? spelled : undefined);
    assert.equal(PluginBuildEnvironmentWitness.holds(witness), confirmed);
  }
}
