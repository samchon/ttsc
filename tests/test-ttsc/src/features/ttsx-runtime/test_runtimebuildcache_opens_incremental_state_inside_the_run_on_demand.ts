import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies a rebuild opens its incremental state only when it asks, inside its
 * own run, and reads each stored document once.
 *
 * Every miss created a check-state directory in the system temp folder, which a
 * killed run left behind (samchon/ttsc#2206), and the seed search read, hashed
 * and parsed the record the refused lookup had just read (samchon/ttsc#2208).
 *
 * 1. Build without asking for check state: require no directory in the run.
 * 2. Move the input and ask twice: require one directory inside the run, removed
 *    afterward, the previous output as the seed, and one document read.
 * 3. Move the input with the build parked instead of stored: require its state
 *    file from step 2, the parked seed and one read per document.
 * 4. Replace the record between its lookup and the seed search: require a second
 *    read that finds the replacement.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store runs real producers over real files; directory listings, seeded bytes and the store's own read counts show the result.
 * @evidence contracts/testing.md#independent-expectations One stored or parked document exists per state, so one read is the least that can prove it; seeded texts are what the producer wrote before.
 * @evidence contracts/testing.md#distinguishing-cases A build that asks for no state, a repeated request for it, a stored and a parked predecessor, and a record replaced between the two readers separate a held document from a stale one.
 * @evidence contracts/testing.md#execution-ownership Owns one temporary root and removes it; producers are in-process, so no process starts.
 */
export function test_runtimebuildcache_opens_incremental_state_inside_the_run_on_demand(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-cache-incremental-")),
  );
  try {
    const directory = path.join(root, "cache");
    let disk = 0;
    let sequence = 0;
    const execute = (props: {
      check?: (open: () => string) => void;
      beforeSeed?: () => void;
      park?: boolean;
    }): { seeded: string | undefined; reads: number; run: string } => {
      ++disk;
      const run = path.join(root, `run-${++sequence}`);
      const emitDir = path.join(run, "emit");
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      let seeded: string | undefined;
      let reads = 0;
      let publication: RuntimeBuildCache.Publication | undefined;
      const built = disk;
      RuntimeBuildCache.run({
        directory,
        runDir: run,
        emitDir,
        projectRoot: root,
        incremental: true,
        capture: () => undefined,
        admit: () => true,
        identity: () => "build",
        replay: (stored) =>
          stored.compilerObservations?.[`state-${built}`] === undefined
            ? "main.ts"
            : undefined,
        recordParked: (fresh) => fresh,
        defer: props.park
          ? (deferred) => {
              publication = deferred;
            }
          : undefined,
        onDecision: (decision) => {
          reads = decision.documentReads;
        },
        build: (incremental): TtscBuildResult => {
          props.check?.(() => incremental!.checkDir!()!);
          props.beforeSeed?.();
          if (incremental!.seedEmit!() !== undefined)
            seeded = fs.readFileSync(output, "utf8");
          fs.writeFileSync(output, `state ${built}`);
          fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: { [output]: [path.join(root, "main.ts")] },
            compilerObservations: { [`state-${built}`]: {} },
          };
        },
      });
      publication?.park();
      return { seeded, reads, run };
    };
    const entries = (run: string): string[] =>
      fs.readdirSync(run).filter((name) => name !== "emit");

    let listed: string[] = [];
    const first = execute({
      check: () => {
        listed = entries(path.join(root, "run-1"));
      },
    });
    assert.deepEqual(listed, [], "a build that asks for no state opens none");
    assert.equal(first.seeded, undefined);

    let opened = "";
    const second = execute({
      check: (open) => {
        opened = open();
        assert.equal(open(), opened, "one build has one state directory");
        fs.writeFileSync(path.join(opened, "lint-state.json"), "lint 2");
      },
    });
    assert.equal(path.dirname(opened), second.run);
    assert.deepEqual(entries(second.run), [], "the build removes its state");
    assert.equal(second.seeded, "state 1");
    assert.equal(second.reads, 1, "one read serves the lookup and the seed");

    // The third build is parked, so the fourth meets it before the record.
    let carried = "";
    const third = execute({
      park: true,
      check: (open) => {
        carried = fs.readFileSync(path.join(open(), "lint-state.json"), "utf8");
      },
    });
    assert.equal(carried, "lint 2", "the state reaches the next rebuild");
    assert.deepEqual([third.seeded, third.reads], ["state 2", 1]);
    const fourth = execute({});
    assert.deepEqual([fourth.seeded, fourth.reads], ["state 3", 2]);

    const record = path.join(
      directory,
      fs
        .readdirSync(directory)
        .find((name) => /^[0-9a-f]{64}\.json$/.test(name))!,
    );
    const fifth = execute({
      beforeSeed: () => {
        fs.copyFileSync(record, record + ".new");
        fs.renameSync(record + ".new", record);
      },
    });
    assert.deepEqual(
      [fifth.seeded, fifth.reads],
      ["state 4", 2],
      "a replaced record is read again",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
