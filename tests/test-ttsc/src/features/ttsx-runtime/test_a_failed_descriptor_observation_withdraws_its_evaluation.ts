import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies an evaluation is complete only if every observation of it was
 * recorded and reported.
 *
 * The loader reuses a descriptor while its recorded inputs hold. An observation
 * that failed without a trace would let it reuse one whose inputs nobody knows.
 * The recorder, its report and its state belong to a process, so each
 * evaluation here gets its own copies of the three modules.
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
 * @evidence contracts/testing.md#execution-ownership One in-process unit loads fresh copies of the modules, restores the cached ones and the environment, and removes its directory. The evaluator process is a boundary case.
 */
export function test_a_failed_descriptor_observation_withdraws_its_evaluation(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-descriptor-record-")),
  );
  const directory = fileURLToPath(
    new URL(
      "../../../../../packages/ttsc/src/launcher/internal/runtime/",
      import.meta.url,
    ),
  );
  const load = createRequire(path.join(directory, "installRuntimeHooks.ts"));
  const owned = [
    "PluginDescriptorInputObservation",
    "PluginDescriptorInputReport",
    "PluginDescriptorInputRecorder",
  ].map((name) => path.join(directory, `${name}.ts`));
  const environment = [
    "TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE",
    "TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT",
  ] as const;
  const cached = owned.map((file) => load.cache[file]);
  const inherited = environment.map((name) => process.env[name]);
  const write = (name: string, text: string): string => {
    fs.writeFileSync(path.join(root, name), text);
    return path.join(root, name);
  };
  const entry = write("plugin.cjs", 'require("./dep.cjs");\n');
  const dependency = write("dep.cjs", "module.exports = 1;\n");
  write("package.json", "{}");
  const digest = (file: string): string =>
    crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

  let evaluations = 0;
  const evaluate = <T>(
    task: (runtime: ReturnType<typeof open> & { out: string }) => T,
  ): T => {
    const out = path.join(root, `report-${evaluations++}.ndjson`);
    process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE = "1";
    process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT = out;
    const runtime = open();
    try {
      return task({ ...runtime, out });
    } finally {
      runtime.report.finish();
    }
  };
  const open = () => {
    for (const file of owned) delete load.cache[file];
    const { PluginDescriptorInputObservation: observation } = load(
      owned[0]!,
    ) as typeof import("../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputObservation");
    const { PluginDescriptorInputReport: report } = load(
      owned[1]!,
    ) as typeof import("../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputReport");
    const { PluginDescriptorInputRecorder: recorder } = load(
      owned[2]!,
    ) as typeof import("../../../../../packages/ttsc/src/launcher/internal/runtime/PluginDescriptorInputRecorder");
    return { observation, recorder, report };
  };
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

  try {
    evaluate(({ observation, out, recorder, report }) => {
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

      process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE = "0";
      report.append(["{}\n"]);
      assert.equal(recorder.begin("./dep.cjs", entry), undefined);
      assert.equal(recorder.beginLoad(entry), undefined);
      assert.deepEqual(observation.snapshot(), snapshot);
    });

    const withdrawals: Record<
      string,
      (runtime: ReturnType<typeof open>) => void
    > = {
      "a condition that throws": ({ observation }) =>
        observation.hold(() => {
          throw new Error("no answer");
        }),
      "a condition that does not hold": ({ observation }) =>
        observation.hold(() => false),
      "a report without a place": ({ report }) => {
        delete process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT;
        report.append(["{}\n"]);
      },
      "a report in an absent directory": ({ report }) => {
        process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT = path.join(
          root,
          "absent",
          "report.ndjson",
        );
        report.append(["{}\n"]);
      },
      "a resolution the recorder did not begin": ({ recorder }) =>
        recorder.end({ parent: entry, specifier: "./dep.cjs", token: {} }, ""),
    };
    for (const [name, withdraw] of Object.entries(withdrawals))
      evaluate((runtime) => {
        runtime.observation.begin();
        withdraw(runtime);
        assert.equal(runtime.observation.snapshot().complete, false, name);
        runtime.observation.begin();
        assert.equal(runtime.observation.snapshot().complete, false, name);
      });
    evaluate(({ observation }) =>
      assert.deepEqual(observation.snapshot(), { complete: false, lines: [] }),
    );

    evaluate(({ observation, out, report }) => {
      observation.begin();
      report.append(["first\n"]);
      process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_OUT = `${out}.next`;
      report.append(["second\n", "third\n"]);
      assert.equal(fs.readFileSync(out, "utf8"), "first\n");
      assert.equal(fs.readFileSync(`${out}.next`, "utf8"), "second\nthird\n");
      assert.deepEqual(observation.snapshot(), {
        complete: true,
        lines: ["first\n", "second\n", "third\n"],
      });
    });

    for (const late of [false, true])
      evaluate(({ recorder }) => {
        recorder.recordFile(entry);
        recorder.watchHooks();
        if (late) registerHooks({}).deregister();
        const { complete, inputs } = recorder.finish();
        assert.equal(complete, !late);
        assert.ok(inputs.includes(entry));
      });
  } finally {
    owned.forEach((file, index) => {
      const module = cached[index];
      if (module === undefined) delete load.cache[file];
      else load.cache[file] = module;
    });
    environment.forEach((name, index) => {
      const value = inherited[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
