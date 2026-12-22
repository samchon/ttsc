import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { unpluginStateTargets } from "../../../../../packages/ttsc/src/internal/unpluginStateTargets";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { refreshProjectRecordFiles } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import {
  COUNTING_HOSTS,
  type CountingHostKind,
  createCountingHost,
} from "../../internal/transform-project-cache/createCountingHost";
import { createGraphProject } from "../../internal/transform-project-cache/createGraphProject";

/**
 * Verifies where the signal files of a project lie, how many there are, and who
 * removes and moves them (samchon/ttsc#2669).
 *
 * A signal must outlive the session that created it, because a host with a
 * persistent cache recorded it as a dependency. So their number may only follow
 * the modules that exist, and a session must not touch those of another one.
 *
 * 1. Build with each kind of host, and assert that all files lie in the project's
 *    ignored cache, one per living module and one for the project.
 * 2. Add and delete a module repeatedly, and assert that its signal goes.
 * 3. Open a second session beside the first, and assert that no signal moves and
 *    the first host builds nothing.
 * 4. End the second, delete a file no module read, and end the first. Prove the
 *    record as a one-shot build does, before and after a module was deleted
 *    while nothing ran. Assert that this moves one file and looks up no module
 *    (samchon/ttsc#2852), and that the next session removes the signal.
 *
 * @evidence contracts/testing.md#behavioral-verification The real plugin, bridge and record proof write a temporary project, and the case reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations The expected set is one file for each module on disk, named by the published naming function.
 * @evidence contracts/testing.md#distinguishing-cases Hosts with a signal per module and hosts with one for the project; a module deleted during a session and one deleted between two.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The compiler, the observer's events and the delays are supplied, and no process, bundler or native watch opens.
 */
export async function test_signal_files_follow_the_living_modules_of_a_project(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const kind of COUNTING_HOSTS)
    await ledger.rowAsync(kind, () => assertSignals(kind));
  ledger.throwIfFailed("the signal files of a host are wrong");
}

const PER_MODULE: readonly CountingHostKind[] = [
  "farm",
  "rspack",
  "turbopack",
  "webpack",
];

async function assertSignals(kind: CountingHostKind): Promise<void> {
  const project = createGraphProject();
  const toolDirectory = hostToolDirectory(project.root);
  const record = projectRecordFile(toolDirectory, project.tsconfig);
  const records = path.dirname(record);
  const files = (): string[] => fs.readdirSync(records).sort();
  const signals = (): Record<string, string> =>
    Object.fromEntries(
      files()
        .filter((name) => name.endsWith(".signal"))
        .map((name) => [
          name,
          fs.readFileSync(path.join(records, name), "utf8"),
        ]),
    );
  const assertPopulation = (label: string): void => {
    const expected = [
      projectSignals.ofProject(record),
      ...(PER_MODULE.includes(kind)
        ? project
            .modules()
            .map((name) => projectSignals.ofModule(record, project.file(name)))
        : []),
    ].map((file) => path.basename(file));
    assert.deepEqual(Object.keys(signals()), expected.sort(), label);
    // An answer of a pooled worker never outlives the signal it belongs to.
    assert.deepEqual(
      files().filter(
        (name) =>
          name !== path.basename(record) &&
          !expected.includes(name.replace(/\.ack$/, "")),
      ),
      [],
      `${label}: nothing else`,
    );
  };

  const first = createCountingHost(kind, project);
  const second = createCountingHost(kind, project);
  const third = createCountingHost(kind, project);
  try {
    await first.settle();
    assertPopulation(`${kind}, the first build`);
    assert.deepEqual(
      fs.readdirSync(project.root).sort(),
      ["node_modules", "src", "tsconfig.json"],
      `${kind} writes nothing beside the sources`,
    );
    assert.equal(
      records,
      path.join(
        project.root,
        "node_modules",
        ".cache",
        "ttsc",
        "unplugin",
        "records",
      ),
    );
    assert.ok(
      unpluginStateTargets(project.root, () => project.file("absent")).includes(
        path.dirname(records),
      ),
      "`ttsc clean` removes them",
    );

    for (let round = 0; round < 3; round += 1) {
      project.write("added.ts", `export const added = ${round};\n`);
      await first.settle([project.file("added.ts")]);
      assertPopulation(`${kind}, round ${round}, added`);
      fs.unlinkSync(project.file("added.ts"));
      await first.settle([project.file("added.ts")]);
      assertPopulation(`${kind}, round ${round}, deleted`);
    }

    const before = signals();
    const opened = await second.settle();
    assert.notDeepEqual(opened.runs, {}, `${kind}, the second session builds`);
    assert.deepEqual(signals(), before, `${kind}, a second session`);
    const untouched = await first.settle();
    assert.deepEqual(untouched.runs, {}, `${kind}, beside a second session`);
    assert.equal(untouched.builds, 0, `${kind}, beside a second session`);

    // Its record forgets a file that no module read, or the start below would
    // find the project changed.
    await second.close();
    fs.unlinkSync(project.file("loose.ts"));
    const without = await first.settle([project.file("loose.ts")]);
    assert.deepEqual(without.runs, {}, `${kind}, without an unread file`);
    await first.close();
    assert.deepEqual(signals(), before, `${kind}, no session is left`);
    const prove = (): void =>
      refreshProjectRecordFiles(
        toolDirectory,
        undefined,
        undefined,
        captureCompilerArguments(resolveCompilerEnvironment()).identity,
      );
    prove();
    assert.deepEqual(signals(), before, `${kind}, an unchanged project`);
    fs.unlinkSync(project.file("gone.ts"));
    prove();
    const name = path.basename(projectSignals.ofProject(record));
    const { [name]: token, ...others } = signals();
    const { [name]: earlier, ...untold } = before;
    assert.notEqual(token, earlier, `${kind}, a changed project`);
    // Had the start looked up its modules, the deleted one's signal were gone.
    assert.deepEqual(others, untold, `${kind}, a start moves one file`);
    await third.settle();
    assertPopulation(`${kind}, a module deleted while nothing ran`);
  } finally {
    await first.close();
    await second.close();
    await third.close();
    project.release();
  }
}
