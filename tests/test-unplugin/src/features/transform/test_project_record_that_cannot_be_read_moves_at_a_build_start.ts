import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { fallbackToolDirectoryLocation } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectoryLocation";
import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { refreshProjectRecordFiles } from "../../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { signalProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/signalProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build start moves a project record it cannot read, with a watching
 * session's bridge or without one, and never brings back a record another
 * process removed.
 *
 * A record is written into the file the host watches, so a signal can read one
 * mid-write, and then writes a bare signal over it. The host runs the project's
 * modules on that move and records the bare bytes, and a delivery of a
 * generation its process already recorded hands the file over without writing
 * it again, so the host's cache can end up holding bytes no proof can run over.
 * Left alone at the next start, those bytes never move, and a module restored
 * from the cache would be served whatever changed while nothing ran.
 *
 * 1. Write a project's record, overwrite it with half of its bytes as a writer
 *    caught mid-write leaves it, and signal it, and assert the signal wrote a
 *    bare signal rather than a record. Refresh without a bridge and then with
 *    one, and assert each moves the bytes again, which still read as no record.
 *    Remove the file and signal it, as a start that listed it before another
 *    process removed it does, and assert it stays removed.
 * 2. Signal readable records starting at zero, nine and two finite values whose
 *    binary64 successor cannot be obtained by adding one. Each of two requests
 *    must move bytes and preserve readable finite signal/project evidence. Then
 *    signal a record of thousands of inputs a full decode would refuse and
 *    assert only the digits change (samchon/ttsc#2333), and, beside a signal
 *    that runs every module, the mark that all were told (samchon/ttsc#2669).
 * 3. Signal bytes that hold a signal member without ending as a record, and assert
 *    each becomes a bare signal. Then signal what cannot be written, and assert
 *    a host that required the move is stopped.
 * 4. Signal a record in private storage, with its mark and without it, and assert
 *    both end as the marked record one signal later, told once a signal of all
 *    modules moved with it.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls record writing, signaling and refresh with and without openHostWatchBridge; asserts truncated records become bare signals, both refresh paths change those bytes while remaining unreadable, and signaling a removed file does not recreate it. Readable signal 0, 9, 9007199254740992 and Number.MAX_VALUE each receive two requests; bytes must move each time while the record stays finite/readable with unchanged project proof. A 4,000-input record in unsorted order with refused evidence keeps every byte but the digits and its inode, which neither a decode nor a full rewrite would leave.
 * @evidence contracts/testing.md#independent-expectations An unreadable record cannot establish cache validity, so the watched signal must move at the next build start. Distinct raw bytes and undefined decoded records express that requirement without reconstructing the signal algorithm. Every finite signal is accepted by the disk schema, so large finite values cannot silently suppress invalidation; immediate before/after raw-byte inequality is the oracle, not a computed successor.
 * @evidence contracts/testing.md#distinguishing-cases Owns half-written, bare-signal, bridge/no-bridge and removed-record states, five endings that only resemble a record's, a missing file, a directory and unqualified private storage, plus ordinary zero, the first unsupported unit-increment magnitude and the maximum finite signal. Sequential byte movement does not certify cross-process receipt or atomic uniqueness. Quiet watch/poll seams retain no native handles and the bridge closes in finally; no host cache replay is exercised.
 * @evidence contracts/testing.md#execution-ownership Unit test: calls the real writeProjectRecordFile, signalProjectRecordFile, readProjectRecordFile and refreshProjectRecordFiles (without and then with an openHostWatchBridge built on quiet seams) over a record file in a real temporary directory. No host cache or build is run.
 */
export async function test_project_record_that_cannot_be_read_moves_at_a_build_start(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-unreadable-record-"),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  TestProject.writeFiles(root, {
    "src/main.ts": "export {};\n",
    "tsconfig.json": JSON.stringify({ include: ["src"] }),
  });
  const tool = path.join(root, ".ttsc");
  const record = projectRecordFile(tool, tsconfig);
  assertSignalTouchesOnlyTheEnd(root);
  assertPrivateRecordsKeepTheirMark(root);
  const signalLedger = new TestFailureLedger();
  for (const signal of [0, 9, 9007199254740992, Number.MAX_VALUE]) {
    signalLedger.row(`signal ${signal}`, () => {
      writeProjectRecordFile(record, {
        compilerArguments: captureCompilerArguments(
          resolveCompilerEnvironment(),
        ),
        inputs: {},
        membership: null,
        root,
        signal,
        tsconfig,
      });
      const accepted = readProjectRecordFile(record);
      assert.ok(accepted, "finite native JSON signals are supported records");
      assert.equal(accepted.signal, signal);
      let priorBytes = fs.readFileSync(record, "utf8");
      for (let request = 0; request < 2; request++) {
        signalProjectRecordFile(record);
        const bytes = fs.readFileSync(record, "utf8");
        assert.notEqual(
          bytes,
          priorBytes,
          `signal ${signal}, request ${request}: each request moves observed bytes`,
        );
        const readable = readProjectRecordFile(record);
        assert.ok(readable, "signaling preserves a readable record");
        assert.equal(Number.isFinite(readable.signal), true);
        assert.deepEqual(readable.inputs, {});
        assert.equal(readable.membership, null);
        assert.equal(readable.root, root);
        assert.equal(readable.tsconfig, tsconfig);
        priorBytes = bytes;
      }
    });
  }
  signalLedger.throwIfFailed("finite signal progression rows failed");
  writeProjectRecordFile(record, {
    compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
    inputs: {},
    membership: null,
    root,
    signal: 0,
    tsconfig,
  });
  const whole = fs.readFileSync(record, "utf8");
  fs.writeFileSync(record, whole.slice(0, Math.floor(whole.length / 2)));
  signalProjectRecordFile(record);
  const bare = fs.readFileSync(record, "utf8");
  assert.equal(
    readProjectRecordFile(record),
    undefined,
    "a signal over a record it cannot read writes no record",
  );
  assert.notEqual(bare, whole.slice(0, Math.floor(whole.length / 2)));

  refreshProjectRecordFiles(tool);
  const moved = fs.readFileSync(record, "utf8");
  assert.notEqual(moved, bare, "a build start moves a record it cannot read");
  assert.equal(readProjectRecordFile(record), undefined);
  const quiet = {
    poll: () => ({ close: () => undefined }),
    watch: () => ({ close: () => undefined }),
  };
  const bridge = openHostWatchBridge(root, quiet);
  try {
    refreshProjectRecordFiles(tool, bridge);
    assert.notEqual(
      fs.readFileSync(record, "utf8"),
      moved,
      "and so does a watching session's first pass",
    );
    assert.equal(readProjectRecordFile(record), undefined);
  } finally {
    await bridge.close();
  }

  fs.rmSync(record);
  signalProjectRecordFile(record);
  assert.equal(
    fs.existsSync(record),
    false,
    "a record another process removed stays removed",
  );
}

/**
 * A signal's work must not follow the record's size. The record below holds
 * thousands of inputs in an order the full writer would sort, and one a full
 * decode would refuse, so either route would leave other bytes.
 */
function assertSignalTouchesOnlyTheEnd(root: string): void {
  const file = path.join(root, "large", "record.json");
  const inputs = Array.from(
    { length: 4_000 },
    (_, index) => `"/${4_000 - index}.ts":{"signal":7}`,
  ).join(",");
  const head = `{"inputs":{${inputs}},"membership":null,"root":"/프로젝트"`;
  const ledger = new TestFailureLedger();
  for (const [before, after, end] of [
    ["9", "10", `,"tsconfig":"/프로젝트/a,\\"signal\\":3.json"}`],
    ["1.7976931348623157e+308", "0", `,"tsconfig":"/a.json"}`],
    ["41", "42", `,"tsconfig":"/a.json","workspaceReplayRequired":true}`],
  ] as const) {
    ledger.row(`in-place signal ${before} -> ${after}`, () => {
      TestProject.writeFiles(root, {
        "large/record.json": `${head},"signal":${before}${end}`,
      });
      const inode = fs.statSync(file, { bigint: true }).ino;
      assert.equal(signalProjectRecordFile(file), true);
      assert.equal(
        fs.readFileSync(file, "utf8") === `${head},"signal":${after}${end}`,
        true,
        `signal ${before} changes nothing but its own digits`,
      );
      assert.equal(fs.statSync(file, { bigint: true }).ino, inode);
    });
  }

  // Once a file that runs every module moved with it, the record says so, once.
  const modules = projectSignals.ofProject(file);
  projectSignals.ensure(modules, "");
  const end = ',"tsconfig":"/a.json"}';
  fs.writeFileSync(file, `${head},"signal":8${end}`);
  for (const signal of [9, 10]) {
    ledger.row(`told mark signal ${signal}`, () => {
      assert.equal(signalProjectRecordFile(file), true);
      assert.equal(
        fs.readFileSync(file, "utf8") ===
          `${head},"signal":${signal},"told":true${end}`,
        true,
        `signal ${signal} marks the record`,
      );
    });
  }
  projectSignals.discard(modules);

  // Bytes that hold a signal member and still do not end as a record does.
  for (const [label, text] of [
    ["torn after a nested signal", '{"inputs":{"/a.ts":{"at":1,"signal":7}'],
    ["a signal in quotes", `${head},"signal":"9","tsconfig":"/a.json"}`],
    ["an infinite signal", `${head},"signal":1e999,"tsconfig":"/a.json"}`],
    ["bytes past its end", `${head},"signal":9,"tsconfig":"/a.json"}}`],
    ["no signal", "{}"],
  ] as const) {
    ledger.row(`bare signal fallback: ${label}`, () => {
      fs.writeFileSync(file, text);
      assert.equal(signalProjectRecordFile(file), true, label);
      assert.match(fs.readFileSync(file, "utf8"), /^\d+:\d+$/, label);
    });
  }

  // What cannot move says so, and stops a host that required the move.
  const absent = path.join(root, "large", "absent.json");
  const directory = path.join(root, "large", "directory.json");
  fs.mkdirSync(directory);
  const before = fs.readFileSync(file, "utf8");
  for (const [target, privateStorage] of [
    [absent, false],
    [directory, false],
    // An ordinary directory is no private storage, even for a whole file.
    [file, true],
  ] as const) {
    ledger.row(
      `unmovable ${path.basename(target)} private=${privateStorage}`,
      () => {
        assert.equal(signalProjectRecordFile(target, privateStorage), false);
        assert.throws(
          () => signalProjectRecordFile(target, privateStorage, true),
          (error: Error) =>
            error.message.includes("cannot invalidate project record") &&
            error.message.includes(target) &&
            error.cause instanceof Error,
        );
      },
    );
  }
  ledger.throwIfFailed(
    "signalProjectRecordFile end-edit and fallback rows failed",
  );
  assert.equal(fs.existsSync(absent), false);
  assert.equal(fs.readFileSync(file, "utf8"), before);

  // Hosts depend on the project's signal, so its move counts without the record.
  projectSignals.ensure(projectSignals.ofProject(directory), "");
  assert.equal(signalProjectRecordFile(directory), true);
}

/**
 * A marked record in private storage moves in place. One that lost its mark is
 * written whole, with the mark its storage requires. Either way it says that
 * all modules were told once their signal moved.
 */
function assertPrivateRecordsKeepTheirMark(root: string): void {
  const toolDirectory = fallbackToolDirectoryLocation(root);
  assert.ok(toolDirectory);
  const file = path.join(toolDirectory, "records", "signaled.json");
  const mark = ',"privateStorage":true';
  try {
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {},
      membership: null,
      privateStorage: true,
      root,
      signal: 6,
      tsconfig: path.join(root, "tsconfig.json"),
    });
    const marked = fs.readFileSync(file, "utf8");
    assert.ok(marked.includes(mark));
    const ledger = new TestFailureLedger();
    for (const told of ["", '"told":true,']) {
      if (told !== "")
        projectSignals.ensure(projectSignals.ofProject(file), "", true);
      const moved = marked.replace('"signal":6,', `"signal":7,${told}`);
      assert.notEqual(moved, marked);
      for (const [variant, before] of [
        ["marked", marked],
        ["unmarked", marked.replace(mark, "")],
      ] as const) {
        ledger.row(`private record ${variant} told=${told !== ""}`, () => {
          fs.writeFileSync(file, before);
          assert.equal(signalProjectRecordFile(file, true), true);
          assert.equal(fs.readFileSync(file, "utf8"), moved);
        });
      }
    }
    ledger.throwIfFailed("private record mark preservation rows failed");
  } finally {
    fs.rmSync(toolDirectory, { force: true, recursive: true });
  }
}
