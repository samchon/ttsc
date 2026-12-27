import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { claimRuntimeProjectDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/claimRuntimeProjectDirectory";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";

/**
 * Verifies that stopped dependency workers and system-cache launchers leave
 * their already proven build available to another run (samchon/ttsc#1922).
 *
 * An adoption writes its receipt, takes the parked directory by one rename and
 * its outputs by another. A process can end before, between or after them, and
 * nothing of it runs afterwards.
 *
 * 1. Adopt a parked build completely, then put the renames after each stop back.
 * 2. Clean the stopped run up as its launcher does, and request the build again
 *    with compilation forbidden.
 * 3. Do the same for a system cache, whose next claim recovers the run, and refuse
 *    a receipt with one part that is another build's.
 *
 * @evidence contracts/testing.md#behavioral-verification The production adoption makes the receipt and the moves, and the production cleanup, claim and request recover them. A fresh request reads the original output with compilation forbidden.
 * @evidence contracts/testing.md#independent-expectations An authored JavaScript string is the expected output, and the two renames alone order the states a stopped process can leave.
 * @evidence contracts/testing.md#distinguishing-cases A worker stopped before taking the build leaves it in the store. A competing move keeps the winner's bytes and the departing run's own unrelated outputs untouched. Both recovery layouts are exercised for worker and system entry adoption. Each forged part of a receipt refuses replay alone, until the original receipt is restored.
 * @evidence contracts/testing.md#execution-ownership This unit owns an external temporary tree and uses the maintained store with authored inputs. It starts no process: a stopped owner is a record of a process id that never exists.
 */
export function test_runtimebuildcache_recovers_adoption_after_a_worker_stops(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-adoption-recovery-")),
  );
  try {
    for (const stopAt of [
      "before-take",
      "lost-claim",
      "after-take",
      "after-outputs",
    ] as const) {
      const directory = path.join(root, stopAt);
      const store = path.join(directory, "store");
      const seed = path.join(directory, "seed");
      const abandoned = path.join(directory, "abandoned");
      assert.equal(
        requestRuntimeEmit(store, seed, true),
        "exports.value = 47;",
      );
      RuntimeBuildCache.parkRequested(seed);
      const parked = stopAdoption(stopAt, store, abandoned);
      const winner = path.join(directory, "winner");
      const unrelated = path.join(abandoned, "emit", "unrelated.js");
      if (stopAt === "lost-claim") {
        fs.renameSync(parked, winner);
        fs.mkdirSync(path.dirname(unrelated), { recursive: true });
        fs.writeFileSync(unrelated, "unrelated");
      }
      RuntimeBuildCache.parkRequested(abandoned);
      if (stopAt === "lost-claim") {
        assert.equal(fs.readFileSync(unrelated, "utf8"), "unrelated");
        assert.equal(
          fs.readFileSync(path.join(winner, "outputs", "main.js"), "utf8"),
          "exports.value = 47;",
        );
        fs.renameSync(winner, parked);
      }
      fs.rmSync(abandoned, { recursive: true });
      assert.equal(
        requestRuntimeEmit(store, path.join(directory, "recovery"), false),
        "exports.value = 47;",
        stopAt,
      );
    }
    for (const stopAt of [
      "before-take",
      "after-take",
      "after-outputs",
    ] as const) {
      const system = path.join(root, "system-" + stopAt);
      const store = path.join(system, "runtime-builds");
      const seed = path.join(system, "project", "seed");
      const abandoned = path.join(system, "project", "abandoned");
      fs.mkdirSync(system, { recursive: true });
      assert.equal(
        requestRuntimeEmit(store, seed, true, system),
        "exports.value = 47;",
      );
      stopAdoption(stopAt, store, abandoned, system);
      const parks = path.join(abandoned, "parks");
      const [name, ...other] = fs.readdirSync(parks);
      assert.ok(name);
      assert.deepEqual(other, []);
      if (stopAt === "after-outputs") {
        const file = path.join(parks, name);
        const receipt = fs.readFileSync(file, "utf8");
        const plan: RuntimeBuildCache.ParkRequest = JSON.parse(receipt);
        assert.ok(plan.launcherAdoption);
        const adoption = (
          change: Partial<typeof plan.launcherAdoption>,
        ): Partial<RuntimeBuildCache.ParkRequest> => ({
          launcherAdoption: { ...plan.launcherAdoption!, ...change },
        });
        const foreign = "b".repeat(64);
        const renamed = `${plan.outputs}.taken`;
        for (const [name, change] of [
          ["another output", adoption({ outputIdentity: "0:0" })],
          ["another directory", adoption({ carriedIdentity: "0:0" })],
          ["another build", adoption({ key: foreign })],
          ["no adoption", { launcherAdoption: undefined }],
          [
            "the address of another build",
            {
              parked: path.join(
                store,
                `${foreign}.pending`,
                path.basename(plan.parked),
              ),
            },
          ],
          [
            "a job of another output",
            { job: { ...(plan.job as object), emitDir: root } },
          ],
          [
            "a job of other inputs",
            { job: { ...(plan.job as object), identity: "other" } },
          ],
          ["a directory no adoption names", { carried: renamed }],
        ] as [string, Partial<RuntimeBuildCache.ParkRequest>][]) {
          const forged = { ...plan, ...change };
          if (forged.carried === renamed) fs.renameSync(plan.carried!, renamed);
          fs.writeFileSync(file, JSON.stringify(forged));
          RuntimeBuildCache.parkRequested(abandoned, store, (directory) =>
            systemRuntimeRunCanChange(directory, system, []),
          );
          assert.equal(fs.existsSync(forged.parked), false, name);
          assert.ok(fs.existsSync(plan.outputs), name);
          if (forged.carried === renamed) fs.renameSync(renamed, plan.carried!);
        }
        fs.writeFileSync(file, receipt);
      }

      const recovery = claimRuntimeProjectDirectory(
        system,
        "recovery",
        undefined,
        (directory) => systemRuntimeRunCanChange(directory, system, []),
      );
      assert.equal(fs.existsSync(abandoned), false);
      assert.equal(
        requestRuntimeEmit(store, recovery, false, system),
        "exports.value = 47;",
        stopAt,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}

/** A process id no system assigns, so its owner has ended. */
const ABSENT_PID = 2_147_483_646;

/** Leave an adoption where a process stopped, and return the parked address. */
function stopAdoption(
  stopAt: "before-take" | "lost-claim" | "after-take" | "after-outputs",
  store: string,
  run: string,
  system?: string,
): string {
  const [parked, ...others] = fs
    .readdirSync(store, { recursive: true, encoding: "utf8" })
    .filter((name) => path.basename(name) === "job.json")
    .map((name) => path.join(store, path.dirname(name)));
  assert.ok(parked);
  assert.deepEqual(others, []);
  requestRuntimeEmit(store, run, false, system);
  if (system !== undefined) ProcessOwnedDirectory.admit(run, ABSENT_PID);
  assert.equal(fs.existsSync(parked), false, "the adoption took the build");
  if (stopAt === "after-outputs") return parked;
  const outputs =
    system === undefined
      ? path.join(run, "emit")
      : path.join(run, "fs", "entry");
  const [taken] = fs
    .readdirSync(path.dirname(outputs))
    .filter((name) => name.includes(".parked-"));
  const moved = path.join(path.dirname(outputs), taken!);
  fs.renameSync(outputs, path.join(moved, "outputs"));
  if (stopAt !== "after-take") fs.renameSync(moved, parked);
  return parked;
}

/** Request one build as a worker or, with a system cache, as a launcher does. */
function requestRuntimeEmit(
  store: string,
  run: string,
  build: boolean,
  systemRoot?: string,
): string {
  const emitDir =
    systemRoot === undefined
      ? path.join(run, "emit")
      : path.join(run, "fs", "entry");
  let publication: RuntimeBuildCache.Publication | undefined;
  const output = path.join(emitDir, "main.js");
  fs.mkdirSync(emitDir, { recursive: true });
  const result = RuntimeBuildCache.run({
    directory: store,
    emitDir,
    ...(systemRoot === undefined
      ? { parkIn: run }
      : {
          runDir: run,
          canChange: (directory: string) =>
            systemRuntimeRunCanChange(directory, systemRoot, []),
          defer: (pending: RuntimeBuildCache.Publication) => {
            publication = pending;
          },
        }),
    identity: () => "fixed request",
    replay: () => undefined,
    admit: (candidate) => candidate.status === 0,
    recordParked: (candidate) => candidate,
    build: () => {
      if (!build) throw new Error("unexpected dependency compile");
      fs.writeFileSync(output, "exports.value = 47;");
      return {
        status: 0,
        diagnostics: [],
        stdout: "",
        stderr: "",
        emittedSources: { [output]: [] },
        compilerObservations: {},
      };
    },
  });
  if (result.status !== 0) throw new Error("dependency emit failed");
  const content = fs.readFileSync(output, "utf8");
  if (build) publication?.park();
  else publication?.abandon();
  return content;
}
