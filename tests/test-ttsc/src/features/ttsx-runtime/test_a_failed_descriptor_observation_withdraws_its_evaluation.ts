import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { Worker, parentPort, workerData } from "node:worker_threads";

import { PluginDescriptorInputObservation as observation } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputObservation";
import { PluginDescriptorInputRecorder as recorder } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputRecorder";
import { PluginDescriptorInputReport as report } from "../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputReport";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/** The evaluation that a thread performs, and the files it finds. */
interface IOrder {
  /** URL of this module, by which the thread knows that the order is its own. */
  unit: string;

  name: string;
  entry: string;
  dependency: string;

  /** The file that takes the report, unless the evaluation names another. */
  out: string;
}

/**
 * Verifies an evaluation is complete only if every observation of it was
 * recorded and reported.
 *
 * The loader reuses a descriptor while its recorded inputs hold. An observation
 * that failed without a trace would let it reuse one whose inputs nobody knows.
 * The recorder, its report and its state belong to a process, as do the
 * variables that turn them on, so each evaluation here has a thread of its
 * own.
 *
 * 1. Record a file and a resolution, and read the same lines from the snapshot and
 *    from the report file.
 * 2. Ask a hook inside another one, and while recording is suspended, and expect
 *    no second record.
 * 3. Take the snapshot of a runtime without hooks, fail the condition, the report
 *    and the recorder once each, and expect an incomplete evaluation that a
 *    second installation does not repair.
 * 4. Register a hook after the descriptor began, and expect an incomplete record.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives the production recorder, report and state over real files and reads the report from the disk.
 * @evidence contracts/testing.md#independent-expectations The authored file names and the SHA-256 of their literal text decide the records; one failure per evaluation decides its status.
 * @evidence contracts/testing.md#distinguishing-cases A complete evaluation stands beside a runtime without hooks, a throwing condition, a report without a place, one in an absent directory, one that changes its place, a foreign token and a late hook.
 * @evidence contracts/testing.md#execution-ownership One unit gives each evaluation a thread with fresh modules and an environment of its own, and removes the directory after the last one. The evaluator process is a boundary case.
 */
export async function test_a_failed_descriptor_observation_withdraws_its_evaluation(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-descriptor-record-")),
  );
  const write = (name: string, text: string): string => {
    fs.writeFileSync(path.join(root, name), text);
    return path.join(root, name);
  };
  try {
    const entry = write("plugin.cjs", 'require("./dep.cjs");\n');
    const dependency = write("dep.cjs", "module.exports = 1;\n");
    write("package.json", "{}");
    // Apart from the sources, whose folder a running evaluation may observe.
    const reports = path.join(root, "reports");
    fs.mkdirSync(reports);
    const absent = path.join(root, "absent", "report.ndjson");
    const ledger = new TestFailureLedger();
    await Promise.all(
      Object.keys(EVALUATIONS).map((name, index) =>
        ledger.rowAsync(name, () => {
          const out = path.join(reports, `${index}.ndjson`);
          return evaluateInThread(
            { unit: import.meta.url, name, entry, dependency, out },
            name === WITHOUT_PLACE
              ? undefined
              : name === ABSENT_DIRECTORY
                ? absent
                : out,
          );
        }),
      ),
    );
    ledger.throwIfFailed("an evaluation reported another completeness");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const WITHOUT_PLACE = "a report without a place";
const ABSENT_DIRECTORY = "a report in an absent directory";

const digest = (file: string): string =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const hashes = (lines: readonly string[]): Map<string, unknown> =>
  new Map(
    lines.map((line) => {
      const { hash, resolved } = JSON.parse(line) as {
        hash: unknown;
        resolved: string;
      };
      return [resolved, hash];
    }),
  );

/** An evaluation that `withdraw` spoils stays incomplete. */
const withdrawn =
  (withdraw: (order: IOrder) => void) =>
  (order: IOrder): void => {
    observation.begin();
    withdraw(order);
    assert.equal(observation.snapshot().complete, false);
    observation.begin();
    assert.equal(observation.snapshot().complete, false);
  };

/** An evaluation whose own code registers a hook, or registers none. */
const hooked =
  (late: boolean) =>
  ({ entry }: IOrder): void => {
    recorder.recordFile(entry);
    recorder.watchHooks();
    if (late) registerHooks({}).deregister();
    const { complete, inputs } = recorder.finish();
    assert.equal(complete, !late);
    assert.ok(inputs.includes(entry));
  };

const EVALUATIONS: Record<string, (order: IOrder) => void> = {
  "a complete evaluation": ({ dependency, entry, out }) => {
    observation.begin();
    recorder.recordFile(entry);
    const outer = recorder.begin("./dep.cjs", entry);
    assert.ok(outer);
    assert.equal(recorder.begin("./dep.cjs", entry), undefined);
    recorder.end(undefined, dependency);
    recorder.end(outer, dependency);
    observation.hold(() => true);
    const snapshot = observation.snapshot();
    assert.equal(snapshot.complete, true);
    const records = hashes(snapshot.lines);
    assert.equal(records.get(entry), digest(entry));
    assert.equal(records.get(dependency), digest(dependency));
    assert.equal(fs.readFileSync(out, "utf8"), snapshot.lines.join(""));

    // The end of the report suspends the recording.
    report.finish();
    report.append(["{}\n"]);
    assert.equal(recorder.begin("./dep.cjs", entry), undefined);
    assert.equal(recorder.beginLoad(entry), undefined);
    assert.deepEqual(observation.snapshot(), snapshot);
  },
  "a condition that throws": withdrawn(() =>
    observation.hold(() => {
      throw new Error("no answer");
    }),
  ),
  "a condition that does not hold": withdrawn(() =>
    observation.hold(() => false),
  ),
  [WITHOUT_PLACE]: withdrawn(() => report.append(["{}\n"])),
  [ABSENT_DIRECTORY]: withdrawn(() => report.append(["{}\n"])),
  "a resolution the recorder did not begin": withdrawn(({ entry }) =>
    recorder.end({ parent: entry, specifier: "./dep.cjs", token: {} }, ""),
  ),
  "a foreign end leaves the outer resolution open": ({ dependency, entry }) => {
    observation.begin();
    const outer = recorder.begin("./dep.cjs", entry);
    assert.ok(outer);
    // Ending an unrelated resolution must NOT pop `outer` via splice(-1, 1).
    recorder.end({ parent: entry, specifier: "./other.cjs", token: {} }, "");
    assert.equal(
      recorder.begin("./dep.cjs", entry),
      undefined,
      "outer resolution was popped by foreign end()",
    );
    recorder.end(outer, dependency);
  },
  "a runtime without hooks": () =>
    assert.deepEqual(observation.snapshot(), { complete: false, lines: [] }),
  "a report that changes its place": ({ out }) => {
    observation.begin();
    report.append(["first\n"]);
    // Evaluated code can do this at any time. The environment is the thread's.
    process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT = `${out}.next`;
    report.append(["second\n", "third\n"]);
    assert.equal(fs.readFileSync(out, "utf8"), "first\n");
    assert.equal(fs.readFileSync(`${out}.next`, "utf8"), "second\nthird\n");
    assert.deepEqual(observation.snapshot(), {
      complete: true,
      lines: ["first\n", "second\n", "third\n"],
    });
  },
  "no late hook": hooked(false),
  "a late hook": hooked(true),
};

/** Perform one evaluation in a thread that records and reports to `place`. */
async function evaluateInThread(
  order: IOrder,
  place: string | undefined,
): Promise<void> {
  const { TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT: _inherited, ...env } = process.env;
  if (place !== undefined) env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT = place;
  const thread = new Worker(new URL(import.meta.url), {
    env: { ...env, TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE: "1" },
    workerData: order,
  });
  let completed = false;
  let failure: unknown;
  thread.once("message", (message) => {
    completed = message === order.name;
  });
  thread.once("error", (error) => {
    failure = error;
  });
  const code = await new Promise<number>((resolve) =>
    thread.once("exit", resolve),
  );
  if (failure !== undefined) throw failure;
  assert.equal(code, 0);
  assert.ok(completed, "the assertions of the thread did not complete");
}

const received = workerData as Partial<IOrder> | null | undefined;
if (received?.unit === import.meta.url) {
  const order = received as IOrder;
  try {
    EVALUATIONS[order.name]!(order);
  } finally {
    report.finish();
  }
  parentPort!.postMessage(order.name);
}
