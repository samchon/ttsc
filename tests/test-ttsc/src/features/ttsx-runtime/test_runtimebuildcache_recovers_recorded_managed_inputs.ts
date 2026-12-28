import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";

/**
 * Verifies a managed backup keeps the inputs recorded at publication (#3545).
 *
 * Recording needs the original input time. Replay needs only the same bytes.
 *
 * 1. Finish a worker or interrupt it and publish its parked output inline.
 * 2. Require one warm record read and no further recording.
 * 3. Rewrite the input and tear each half in turn, parking between recoveries.
 * 4. Change the proof, job, input or output and count builds and recordings.
 *
 * @evidence contracts/testing.md#behavioral-verification The cache publishes, moves, adopts and republishes real outputs. The producer records a source hash only under the original timestamp. Replay checks the current bytes.
 * @evidence contracts/testing.md#independent-expectations Distinct authored timestamps distinguish another recording from replay. Producer numbers and separate call counts identify the delivered generation.
 * @evidence contracts/testing.md#distinguishing-cases Both publication paths face a torn bundle and a torn record. An empty legacy marker still permits recording. Changes to the sealed job, environment, completion or output cannot authorize recovery.
 * @evidence contracts/testing.md#execution-ownership This discovered unit uses in-process callbacks over temporary stores. It runs no compiler, worker or launcher.
 */
export async function test_runtimebuildcache_recovers_recorded_managed_inputs(): Promise<void> {
  for (const mode of [
    "worker",
    "inline",
    "legacy",
    "changed-input",
    "changed-output",
    "swapped-directory",
    "changed-job",
    "wrong-variant",
    "damaged-marker",
  ]) {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-proof-"));
    const directory = path.join(root, "runtime-builds");
    const source = path.join(root, "main.ts");
    const canChange = (folder: string) =>
      systemRuntimeRunCanChange(folder, root, []);
    const write = (text: string, stamp: number) => {
      fs.writeFileSync(source, text);
      fs.utimesSync(source, stamp, stamp);
    };
    const hash = (bytes: string | Buffer) =>
      crypto.createHash("sha256").update(bytes).digest("hex");
    const read = () => hash(fs.readFileSync(source));
    let builds = 0;
    let recordings = 0;
    let sequence = 0;
    const request = async (action: "worker" | "stop" | "inline") => {
      const runDir = path.join(root, "project", `run-${++sequence}`);
      const emitDir = path.join(
        runDir,
        "deps",
        "a".repeat(16),
        "gen-" + "b".repeat(32),
      );
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      const before = fs.statSync(source).mtimeMs;
      const record = (result: TtscBuildResult, stamp: unknown) => {
        recordings++;
        if (fs.statSync(source).mtimeMs !== stamp) return result;
        return {
          ...result,
          compilerObservations: {
            [source]: { readFile: { ok: true as const, hash: read() } },
          },
        };
      };
      let publication: RuntimeBuildCache.Publication | undefined;
      const decisions: [string, number, number][] = [];
      RuntimeBuildCache.run({
        directory,
        runDir,
        canChange,
        emitDir,
        parkIn: action === "inline" ? undefined : runDir,
        defer:
          action === "inline"
            ? undefined
            : (pending) => (publication = pending),
        identity: () => "project",
        environmentValue: () => "on",
        parked: () => before,
        record: (result) => record(result, before),
        recordParked: record,
        admit: (result) => result.compilerObservations !== undefined,
        replay: (result) => {
          const observed = result.compilerObservations?.[source]?.readFile;
          return observed?.ok && observed.hash === read() ? undefined : source;
        },
        onDecision: ({ outcome, documentReads, outputReads }) =>
          decisions.push([outcome, documentReads, outputReads]),
        build: () => {
          fs.writeFileSync(output, `build ${++builds}`);
          return {
            status: 0,
            stdout: "",
            stderr: "",
            diagnostics: [],
            environmentInputs: { MODE: "on" },
            emittedSources: { [output]: [source] },
          };
        },
      });
      const text = fs.readFileSync(output, "utf8");
      if (action === "stop") {
        assert.equal(publication!.step(), false);
        publication!.abandon();
      } else if (publication !== undefined)
        for (;;) {
          const step = publication.step();
          if (step === true) break;
          if (step !== false) await step;
        }
      if (sequence === 1 && (mode === "legacy" || action === "stop")) {
        const parks = path.join(runDir, "parks");
        const signal = fs
          .readdirSync(parks)
          .find((name) => name.endsWith(".published"));
        if (action === "stop") assert.equal(signal, undefined);
        else {
          assert.ok(signal);
          fs.writeFileSync(path.join(parks, signal), "");
        }
      }
      RuntimeBuildCache.parkRequested(runDir, directory, canChange);
      RuntimeBuildCache.parkRequested(runDir, directory, canChange);
      return { text, decisions };
    };
    write("original", 100);
    if (mode === "inline") {
      await request("stop");
      assert.equal(recordings, 1);
      await request("inline");
    } else await request("worker");
    assert.deepEqual((await request("inline")).decisions, [["reused", 1, 0]]);
    assert.deepEqual([builds, recordings], [1, mode === "inline" ? 2 : 1]);

    const pending = path.join(
      directory,
      fs.readdirSync(directory).find((name) => name.endsWith(".pending"))!,
    );
    const parked = path.join(pending, fs.readdirSync(pending)[0]!);
    const outputs = path.join(parked, "outputs");
    const marker = path.join(parked, "publication-completed");
    const tear = (suffix: string) =>
      fs.writeFileSync(pending.replace(/\.pending$/, suffix), "torn");
    if (mode === "legacy") {
      tear(".json");
      assert.equal((await request("inline")).text, "build 1");
      assert.deepEqual([builds, recordings], [1, 2]);
    }
    if (mode === "damaged-marker") fs.appendFileSync(marker, "torn");
    if (mode === "changed-output")
      fs.writeFileSync(path.join(outputs, "main.js"), "foreign output");
    if (mode === "swapped-directory") {
      const held = outputs + ".old";
      fs.renameSync(outputs, held);
      fs.mkdirSync(outputs);
      fs.renameSync(path.join(held, "main.js"), path.join(outputs, "main.js"));
    }
    if (mode === "changed-job" || mode === "wrong-variant") {
      const file = path.join(parked, "job.json");
      const job = JSON.parse(fs.readFileSync(file, "utf8"));
      delete job.checksum;
      if (mode === "changed-job") job.result.stdout = "other job";
      else job.result.environmentInputs.MODE = environmentDigest("off");
      job.checksum = hash(JSON.stringify(job));
      fs.writeFileSync(file, JSON.stringify(job));
    }

    write(mode === "changed-input" ? "modified" : "original", 200);
    tear(".bundle");
    const recovered = await request("worker");
    if (mode === "worker" || mode === "inline" || mode === "legacy") {
      const expected = mode === "worker" ? 1 : 2;
      assert.deepEqual(
        [builds, recordings],
        [1, expected],
        "managed recovery repeated input recording",
      );
      assert.equal(recovered.text, "build 1");
      tear(".json");
      assert.equal((await request("inline")).text, "build 1");
      assert.deepEqual([builds, recordings], [1, expected]);
    } else {
      assert.equal(recovered.text, "build 2", mode);
      assert.equal(builds, 2, mode);
      const retried = [
        "swapped-directory",
        "changed-job",
        "damaged-marker",
      ].includes(mode);
      assert.equal(recordings, retried ? 3 : 2, mode);
    }
  }
}
