import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { unpluginState } from "../../../../../packages/ttsc/src/internal/unpluginState";
import { PROJECT_RECORD_DIRECTORY } from "../../../../../packages/unplugin/src/core/bridge/PROJECT_RECORD_DIRECTORY";
import type { TtscProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/TtscProjectRecord";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { refreshProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFile";
import { refreshProjectRecordFiles } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { signalProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/signalProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a record or signal that cannot be moved stops a start only where a
 * cache would restore modules, and that nothing unsafe is written through.
 *
 * The files of a record are the only news a restored cache gets. A start that
 * ignored a refusal would serve old modules, while one that always stopped
 * would fail builds that restore nothing.
 *
 * 1. Put a directory or a link where a signal or a record belongs, and ask for a
 *    move, a removal and a write, with and without a required restoration.
 * 2. Let another process create a signal, or remove its directory, between the
 *    look and the write.
 * 3. Interrupt the proof of a record.
 *
 * @evidence contracts/testing.md#behavioral-verification The signal, record and refresh operations run on real files, whose bytes are compared afterwards.
 * @evidence contracts/testing.md#independent-expectations A directory cannot be opened for writing and a link is no record file, so the refusals follow from the file system.
 * @evidence contracts/testing.md#distinguishing-cases Each obstacle is met once by a required restoration, which throws, and once by an optional one, which leaves the files alone.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on temporary directories. The race is given through the documented look and creation callbacks, and no process runs.
 */
export function test_an_unsafe_signal_stops_only_a_required_restoration(): void {
  const ledger = new TestFailureLedger();
  const setup = (privateStorage = false) => {
    const root = TestProject.physicalPath(
      TestProject.createProject({ "tsconfig.json": "{}" }),
    );
    const tsconfig = path.join(root, "tsconfig.json");
    const tool = privateStorage
      ? path.join(
          root,
          unpluginState.userDirectoryName(),
          "hosts",
          "a".repeat(32),
        )
      : path.join(root, ".ttsc");
    const file = projectRecordFile(tool, tsconfig);
    const record: TtscProjectRecord = {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {},
      membership: null,
      ...(privateStorage ? { privateStorage: true as const } : {}),
      root,
      signal: 0,
      tsconfig,
    };
    writeProjectRecordFile(file, record);
    return {
      file,
      record,
      root,
      tool,
      tsconfig,
      signal: projectSignals.ofProject(file),
      number: () => readProjectRecordFile(file)?.signal,
    };
  };

  ledger.row("a signal that another process creates first", () => {
    const { signal } = setup();
    fs.writeFileSync(signal, "theirs");
    let looks = 0;
    projectSignals.ensure(signal, "module.ts", false, undefined, (file) =>
      looks++ === 0 ? undefined : fs.lstatSync(file),
    );
    assert.equal(looks, 2);
    projectSignals.ensure(
      signal,
      "module.ts",
      false,
      undefined,
      () => undefined,
    );
    assert.equal(fs.readFileSync(signal, "utf8"), "theirs");
  });
  ledger.row("a directory that disappears before the signal is written", () => {
    const { signal } = setup();
    assert.throws(
      () =>
        projectSignals.ensure(signal, "module.ts", false, () =>
          fs.rmSync(path.dirname(signal), { recursive: true }),
        ),
      { code: "ENOENT" },
    );
  });
  ledger.row("an answer to a signal that is gone", () => {
    const { signal } = setup();
    const before = fs.readdirSync(path.dirname(signal));
    projectSignals.acknowledge(signal);
    assert.deepEqual(fs.readdirSync(path.dirname(signal)), before);
  });

  ledger.row("a link in the place of a record", () => {
    const { file, record, root } = setup();
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    fs.rmSync(file);
    fs.symlinkSync(
      target,
      file,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.throws(
      () => writeProjectRecordFile(file, record),
      /unsafe project record file/,
    );
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  });
  ledger.row("a directory in the place of a shared signal", () => {
    const { file, number, signal } = setup();
    fs.mkdirSync(signal);
    assert.equal(signalProjectRecordFile(file, false, true), true);
    assert.equal(number(), 1, "the record tells the move alone");
  });
  ledger.row("a directory in the place of a private signal", () => {
    const { file, number, signal } = setup(true);
    fs.mkdirSync(signal);
    assert.equal(signalProjectRecordFile(file, true), false);
    assert.throws(
      () => signalProjectRecordFile(file, true, true),
      /cannot invalidate project record/,
    );
    assert.equal(number(), 0, "an unsafe storage is not written");
  });
  ledger.row("a private record that is no longer there", () => {
    const { file } = setup(true);
    fs.rmSync(file);
    const refresh = (required: boolean) =>
      refreshProjectRecordFile(
        file,
        undefined,
        undefined,
        undefined,
        true,
        required,
      );
    assert.equal(refresh(false), undefined);
    assert.throws(() => refresh(true), /unavailable private project record/);
  });
  ledger.row("the record of a deleted project that cannot be removed", () => {
    const { file, signal, tsconfig } = setup();
    fs.rmSync(tsconfig);
    fs.mkdirSync(signal);
    const refresh = (required: boolean) =>
      refreshProjectRecordFile(
        file,
        undefined,
        undefined,
        undefined,
        false,
        required,
      );
    assert.equal(refresh(false), undefined);
    assert.throws(() => refresh(true), /cannot remove project record/);
    assert.equal(fs.existsSync(file), true);
    fs.rmdirSync(signal);
    assert.equal(refresh(true), undefined);
    assert.equal(fs.existsSync(file), false);
  });
  ledger.row("a proof that is interrupted", () => {
    const { file, number, record, root } = setup();
    const evidence = { identity: root, missing: false };
    writeProjectRecordFile(file, {
      ...record,
      inputs: { [path.join(root, "input.ts")]: evidence },
    });
    const refresh = (holds: () => boolean) =>
      refreshProjectRecordFile(
        file,
        undefined,
        undefined,
        undefined,
        false,
        false,
        false,
        holds,
      );
    refresh(() => true);
    assert.equal(number(), 0);
    refresh(() => {
      throw new Error("the input went away");
    });
    assert.equal(number(), 1, "what cannot be proven has moved");
  });
  ledger.row("a signal without its record", () => {
    const { number, tool } = setup();
    const orphan = path.join(tool, PROJECT_RECORD_DIRECTORY, "orphan.signal");
    fs.mkdirSync(orphan);
    refreshProjectRecordFiles(tool);
    assert.throws(
      () =>
        refreshProjectRecordFiles(
          tool,
          undefined,
          undefined,
          undefined,
          false,
          true,
        ),
      /unsafe project signal file/,
    );
    assert.equal(number(), 0, "the record beside it still holds");
  });
  // A link to itself needs no permission, except on Windows.
  if (process.platform !== "win32")
    ledger.row("records that cannot be listed", () => {
      const { root } = setup();
      const tool = path.join(root, "loop");
      fs.mkdirSync(tool);
      fs.symlinkSync(
        PROJECT_RECORD_DIRECTORY,
        path.join(tool, PROJECT_RECORD_DIRECTORY),
      );
      refreshProjectRecordFiles(tool);
      assert.throws(
        () =>
          refreshProjectRecordFiles(
            tool,
            undefined,
            undefined,
            undefined,
            false,
            true,
          ),
        /cannot inspect project records before cache restoration/,
      );
    });
  ledger.throwIfFailed("a restoration went on over a record it cannot move");
}
