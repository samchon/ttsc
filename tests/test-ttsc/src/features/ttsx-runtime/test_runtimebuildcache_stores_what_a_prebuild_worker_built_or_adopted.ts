import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies a park-in process that also publishes, the dependency prebuild
 * worker, stores what it built or adopted and takes its park request back.
 *
 * A dependency build made in a run's processes is left to the run's launcher,
 * which parks it when the program ends. Parked builds were only ever adopted
 * and parked again, so every run read their outputs file by file. A worker,
 * which nobody waits for once it built, stores them instead; until it does, its
 * saved request keeps the build for the launcher.
 *
 * 1. Build fresh, publish, and require a record and no park request left.
 * 2. Build fresh without publishing. Replay the saved request after the move.
 * 3. Adopt that build. An occupied address must leave it with the worker.
 *    Publish it and require a later request to restore without building.
 * 4. Occupy the next destination with a different job. Only freeing it lets
 *    the launcher transfer the fresh outputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store runs a real producer over an owned tree; build counts, park request files, records and parked directories show which path each request took.
 * @evidence contracts/testing.md#independent-expectations The scenario decides which requests build, publish or park, so the expected files and counts follow from it rather than from the store's code.
 * @evidence contracts/testing.md#distinguishing-cases Publication withdraws fresh and adopted requests. A repeated move must preserve both the committed output and an unrelated job at an occupied address.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls the portable store over an owned temporary tree; no compiler or product host runs and finally removes the tree.
 */
export async function test_runtimebuildcache_stores_what_a_prebuild_worker_built_or_adopted(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-cache-worker-"));
  try {
    const directory = path.join(root, "store");
    let builds = 0;
    let sequence = 0;
    const request = (
      mode: "worker" | "inline",
    ): {
      runDir: string;
      text: string;
      publication?: RuntimeBuildCache.Publication;
    } => {
      let publication: RuntimeBuildCache.Publication | undefined;
      const runDir = path.join(root, `run-${++sequence}`);
      const emitDir = path.join(runDir, "deps", "emit");
      fs.mkdirSync(emitDir, { recursive: true });
      const observed = (fresh: TtscBuildResult): TtscBuildResult => ({
        ...fresh,
        compilerObservations: { disk: {} },
      });
      const result = RuntimeBuildCache.run({
        directory,
        emitDir,
        admit: () => true,
        identity: () => "dependency",
        replay: (stored) =>
          stored.compilerObservations?.disk === undefined ? "disk" : undefined,
        record: observed,
        parked: () => ({}),
        recordParked: observed,
        parkIn: mode === "worker" ? runDir : undefined,
        defer:
          mode === "worker"
            ? (deferred) => {
                publication = deferred;
              }
            : undefined,
        build: (): TtscBuildResult => {
          builds++;
          const output = path.join(emitDir, "index.js");
          fs.writeFileSync(output, `build ${builds}`);
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: { [output]: [path.join(root, "index.ts")] },
          };
        },
      });
      assert.equal(result.status, 0);
      const served = Object.keys(result.emittedSources ?? {})[0]!;
      return { runDir, text: fs.readFileSync(served, "utf8"), publication };
    };
    const publish = async (
      publication: RuntimeBuildCache.Publication | undefined,
    ): Promise<void> => {
      assert.ok(publication, "a publishing worker takes its publication");
      for (;;) {
        const progress = publication.step();
        if (progress === true) return;
        if (progress !== false) await progress;
      }
    };
    const requests = (runDir: string): string[] => {
      const parks = path.join(runDir, "parks");
      return fs.existsSync(parks) ? fs.readdirSync(parks) : [];
    };
    const planOf = (runDir: string): RuntimeBuildCache.ParkRequest => {
      const file = path.join(runDir, "parks", requests(runDir)[0]!);
      return JSON.parse(fs.readFileSync(file, "utf8"));
    };
    const store = (suffix: string): string[] =>
      fs.existsSync(directory)
        ? fs
            .readdirSync(directory)
            .filter(
              (name) => name.endsWith(suffix) && !name.endsWith(".moved.json"),
            )
        : [];
    const parked = (): string[] =>
      store(".pending").flatMap((container) =>
        fs.readdirSync(path.join(directory, container)),
      );

    // A fresh build is left to the launcher until it is stored.
    const fresh = request("worker");
    assert.equal(requests(fresh.runDir).length, 1, "kept for the launcher");
    await publish(fresh.publication);
    assert.deepEqual(requests(fresh.runDir), [], "stored, so taken back");
    assert.equal(store(".json").length, 1);
    RuntimeBuildCache.parkRequested(fresh.runDir, directory);
    assert.deepEqual(parked(), [], "nothing parked besides the record");

    // A worker stopped before storing leaves the build to the launcher.
    for (const name of store(".json").concat(store(".bundle")))
      fs.rmSync(path.join(directory, name));
    const stopped = request("worker");
    assert.equal(builds, 2);
    stopped.publication!.park();
    assert.equal(requests(stopped.runDir).length, 1);
    RuntimeBuildCache.parkRequested(stopped.runDir, directory);
    assert.equal(parked().length, 1, "the launcher parked it");
    RuntimeBuildCache.parkRequested(stopped.runDir, directory);
    assert.equal(parked().length, 1, "replay removed the committed park");

    // A worker that adopts the parked build stores it and takes back its
    // receipt, so the launcher parks nothing again.
    const adopted = request("worker");
    assert.equal(builds, 2, "adopted, not built");
    assert.equal(adopted.text, "build 2");
    assert.deepEqual(parked(), [], "taken out of the store");
    assert.equal(requests(adopted.runDir).length, 1, "its receipt");
    const carry = planOf(adopted.runDir);
    fs.mkdirSync(carry.parked, { recursive: true });
    RuntimeBuildCache.parkRequested(adopted.runDir, directory);
    assert.deepEqual(fs.readdirSync(carry.parked), []);
    assert.equal(fs.existsSync(carry.outputs), true);
    fs.rmdirSync(carry.parked);
    await publish(adopted.publication);
    assert.deepEqual(requests(adopted.runDir), [], "stored, so taken back");
    RuntimeBuildCache.parkRequested(adopted.runDir, directory);
    assert.deepEqual(parked(), [], "nothing parked again");
    assert.equal(store(".json").length, 1);

    const restored = request("inline");
    assert.equal(builds, 2, "restored from the record");
    assert.equal(restored.text, "build 2");

    for (const name of store(".json").concat(store(".bundle")))
      fs.rmSync(path.join(directory, name));
    const blocked = request("worker");
    blocked.publication!.park();
    const plan = planOf(blocked.runDir);
    fs.mkdirSync(plan.parked, { recursive: true });
    const job = path.join(plan.parked, "job.json");
    fs.writeFileSync(job, "occupied");
    RuntimeBuildCache.parkRequested(blocked.runDir, directory);
    assert.equal(fs.readFileSync(job, "utf8"), "occupied");
    assert.equal(
      fs.readFileSync(path.join(plan.outputs, "index.js"), "utf8"),
      "build 3",
    );
    fs.unlinkSync(job);
    fs.rmdirSync(plan.parked);
    RuntimeBuildCache.parkRequested(blocked.runDir, directory);
    assert.equal(request("inline").text, "build 3");
    assert.equal(builds, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
