import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginLoadAnswers";
import { WitnessedLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/WitnessedLoadAnswers";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a Go environment is asked for again only when something it rests on
 * has moved, and that its observations reach only the load that wants them.
 *
 * Go names its settings file in its answer, so a reading that does not know the
 * name runs Go twice. Every launch is a new process and would pay that again; a
 * name taken over without a check would prove an answer by the wrong file.
 *
 * 1. Read with a known, a recorded, an unknown, a wrong and a never resting name,
 *    and count the questions. Ask for the launcher's own version again after
 *    each thing it depends on.
 * 2. Record an answer, serve it, and refuse to start Go.
 * 3. Store answers of a wrong shape, and one whose witness does not hold.
 * 4. Report observations inside, beside and after a load that ends in an error.
 *
 * @evidence contracts/testing.md#behavioral-verification GoEnvironmentReading and WitnessedLoadAnswers run whole over a real record store.
 * @evidence contracts/testing.md#independent-expectations The number of questions follows from which input the row moves; names and answers are authored.
 * @evidence contracts/testing.md#distinguishing-cases Each row moves one input of an answer that was served before, and each refused record differs from the accepted one in one fact.
 * @evidence contracts/testing.md#execution-ownership One unit with its own folder; `AuthoredGoTool` answers for Go, so no process starts.
 */
export function test_go_environment_readings_ask_only_for_what_moved(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-asked-"));
  const module = path.join(root, "module");
  const other = path.join(root, "other");
  for (const directory of [module, other]) fs.mkdirSync(directory);
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const base: NodeJS.ProcessEnv = {
    APPDATA: root,
    GOTOOLCHAIN: "local",
    HOME: root,
    XDG_CONFIG_HOME: root,
  };
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: path.join(root, "cache"),
    env: base,
  });
  const read = (
    env: NodeJS.ProcessEnv,
    identities: PluginContentIdentities.Store | undefined,
    directory: string = module,
  ) => {
    const witness: PluginBuildEnvironmentWitness.Record = new Map();
    const { commands, value } = go.record(() =>
      GoEnvironmentReading.read(
        go.binary,
        directory,
        env,
        ["GOFLAGS"],
        witness,
        identities,
      ),
    );
    return { asked: commands.length, value, witness };
  };

  // 1. The run is a variable of every launch and does not choose the file.
  const located = AuthoredGoTool.settings({ cwd: module, env: base }).file;
  const recordedHome = path.join(root, "recorded");
  const recordedEnv = {
    ...base,
    APPDATA: recordedHome,
    HOME: recordedHome,
    XDG_CONFIG_HOME: recordedHome,
  };
  const recordedFile = AuthoredGoTool.settings({
    cwd: module,
    env: recordedEnv,
  }).file;
  PluginLoadAnswers.write(
    store,
    "go-environment-file",
    [
      go.binary,
      [
        null,
        recordedHome,
        recordedHome,
        recordedHome,
        process.platform === "win32" ? recordedHome : null,
      ],
    ],
    recordedFile,
  );

  for (const [name, env, identities, asked] of [
    ["unknown", { ...base, RUN: "1" }, store, 2],
    ["known to the process", { ...base, RUN: "1" }, undefined, 1],
    ["recorded by another process", recordedEnv, store, 1],
    [
      "of another user",
      { ...base, APPDATA: other, HOME: other, XDG_CONFIG_HOME: other },
      store,
      2,
    ],
  ] as const) {
    const reading = read(env, identities);
    assert.equal(reading.asked, asked, name);
    assert.equal(reading.value?.local, true, name);
    assert.equal(
      reading.witness.has(reading.value!.values.GOENV as string),
      true,
      name,
    );
  }

  const scratch = read({ ...base, GOTMPDIR: root }, undefined);
  const launch = read({ ...base, RUN: "3" }, undefined);

  const naming =
    (next: () => string) =>
    (query: answerCommands.ICommand): answerCommands.IReply => ({
      stdout: JSON.stringify({
        ...JSON.parse(go.answer(query).stdout as string),
        GOENV: next(),
      }),
    });
  const moved = path.join(root, "moved");
  go.reply = naming(() => moved);
  const corrected = read({ ...base, RUN: "4" }, store);
  assert.equal(corrected.asked, 2, "a wrong name costs one question");
  assert.deepEqual(
    [corrected.witness.has(located), corrected.witness.has(moved)],
    [false, true],
  );
  let names = 0;
  go.reply = naming(() => path.join(root, `settings-${++names}`));
  const restless = read({ ...base, RUN: "5" }, undefined);
  assert.deepEqual([restless.asked, restless.value], [3, undefined]);
  assert.equal(PluginBuildEnvironmentWitness.holds(restless.witness), false);
  go.reply = () => undefined;

  // Without GOTOOLCHAIN the launcher must state its own version once.
  const free: NodeJS.ProcessEnv = { GOENV: "off" };
  for (const [name, env, directory, asked, change] of [
    ["first", free, module, 2, undefined],
    ["unchanged", free, module, 1, undefined],
    ["another variable", { ...free, RUN: "1" }, module, 2, undefined],
    ["another directory", { ...free, RUN: "1" }, other, 2, undefined],
    ["unchanged there", { ...free, RUN: "1" }, other, 1, undefined],
    [
      "another tool",
      { ...free, RUN: "1" },
      other,
      2,
      () => AuthoredGoTool.install(go.sdk, "another go"),
    ],
  ] as const) {
    change?.();
    const reading = read(env, undefined, directory);
    assert.equal(reading.asked, asked, name);
    assert.equal(reading.value?.local, true, name);
    assert.equal(reading.witness.has(go.binary), true, name);
  }
  const version = read(
    { ...free, RUN: "1", TEMP: root, GOTMPDIR: root },
    undefined,
    other,
  );
  assert.equal(version.value?.local, true);
  assert.deepEqual(
    [scratch.asked, launch.asked, version.asked],
    [1, 1, 1],
    "unneeded Go location or version queries",
  );

  // 2. A caller can still refuse the tool before it starts.
  const recorded = (env: NodeJS.ProcessEnv, beforeGo: () => void) =>
    go.record(() =>
      GoEnvironmentReading.recorded(
        go.binary,
        module,
        env,
        ["GOFLAGS"],
        undefined,
        store,
        undefined,
        undefined,
        undefined,
        beforeGo,
      ),
    );
  const starts: number[] = [];
  const count = (): void => void starts.push(go.commands.length);
  const asked = go.commands.length;
  const answered = recorded(base, count);
  assert.deepEqual(starts, [asked], "asked once, before Go");
  assert.notEqual(answered.commands.length, 0);
  const served = recorded(base, count);
  assert.deepEqual([served.commands, starts.length], [[], 1]);
  assert.deepEqual(served.value, answered.value);
  const refused = go.commands.length;
  assert.throws(
    () =>
      recorded({ ...base, RUN: "refused" }, () => {
        throw new Error("the tool moved");
      }),
    /the tool moved/,
  );
  assert.equal(go.commands.length, refused);

  // 3. A record is served whole or not at all.
  const settings = path.join(root, "settings");
  const witness: PluginBuildEnvironmentWitness.Record = new Map();
  PluginBuildEnvironmentWitness.add(witness, settings);
  const rows = [...witness];
  const text = (value: unknown): value is string => typeof value === "string";
  for (const [name, entry, value] of [
    ["whole", { value: "kept", witness: rows }, "kept"],
    ["no object", "kept", undefined],
    ["nothing", null, undefined],
    ["another value", { value: 1, witness: rows }, undefined],
    ["no witness", { value: "kept" }, undefined],
    ["a longer row", { value: "kept", witness: [["a", "b", "c"]] }, undefined],
    ["a row without text", { value: "kept", witness: [["a", 1]] }, undefined],
    ["a path without text", { value: "kept", witness: [[1, "b"]] }, undefined],
    ["a row that is none", { value: "kept", witness: ["ab"] }, undefined],
  ] as const) {
    PluginLoadAnswers.write(store, "unit", "shape", entry);
    assert.equal(
      WitnessedLoadAnswers.read(store, "unit", "shape", text)?.value,
      value,
      name,
    );
  }
  WitnessedLoadAnswers.write(store, "unit", "proven", "kept", witness);
  assert.equal(
    WitnessedLoadAnswers.read(store, "unit", "proven", text)?.value,
    "kept",
  );
  fs.writeFileSync(settings, "");
  assert.equal(
    WitnessedLoadAnswers.read(store, "unit", "proven", text),
    undefined,
  );
  WitnessedLoadAnswers.write(store, "unit", "late", "kept", witness);
  assert.equal(PluginLoadAnswers.read(store, "unit", "late"), undefined);

  // 4. What lies in the working directory belongs to its own owner.
  const seen: [string, string[]][] = [];
  const observing =
    (name: string) =>
    (record: PluginBuildEnvironmentWitness.Record): void =>
      void seen.push([name, [...record.keys()]]);
  const native: PluginBuildEnvironmentWitness.Record = new Map();
  PluginBuildEnvironmentWitness.addDirectoryIdentity(native, module);
  PluginBuildEnvironmentWitness.addEnvironment(native, "PATH", "");
  PluginBuildEnvironmentWitness.requireToolchainProbe(native);
  for (const file of [module, `${module}/go.mod`, `${module}/go.work`])
    PluginBuildEnvironmentWitness.add(native, path.normalize(file));
  const report = (): void =>
    GoEnvironmentReading.reportRecovery(native, module);
  const { withRecoveryObservations } = GoEnvironmentReading;
  withRecoveryObservations(observing("own"), report);
  assert.deepEqual(seen, [], "nothing outside, nothing told");
  const outside = [path.join(root, "go.mod"), settings];
  for (const file of outside) PluginBuildEnvironmentWitness.add(native, file);
  withRecoveryObservations(observing("outer"), () => {
    assert.throws(
      () =>
        withRecoveryObservations(observing("inner"), () => {
          report();
          throw new Error("the load failed");
        }),
      /the load failed/,
    );
    withRecoveryObservations(undefined, report);
    report();
  });
  report();
  assert.deepEqual(seen, [
    ["inner", outside],
    ["outer", outside],
  ]);
}
