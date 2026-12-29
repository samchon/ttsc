import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredRuntimeStore } from "../../internal/AuthoredRuntimeStore";

/**
 * Verifies a system store moves only its own run's build to a parked address.
 *
 * A request to park names two folders and is read back from a file. Moving a
 * folder the run does not own would take a user's files, and an address outside
 * the store would leave a build nobody collects. Each row changes one part of a
 * request that is valid otherwise.
 *
 * 1. Park a valid request read from a run and one of the launcher itself.
 * 2. Change one part of the request, the run or the store at a time: nothing moves
 *    and the target stays as it was.
 * 3. Do the same with the requests that a run saves for an entry build and for an
 *    adopted one, and put another folder or a link in place of the outputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store moves real folders, and the test looks at both ends of each move.
 * @evidence contracts/testing.md#independent-expectations The test writes every folder name in the layout a run uses and names the part each row breaks. A script holds the number of its build.
 * @evidence contracts/testing.md#distinguishing-cases Four valid requests move; a foreign area, generation, address, occupied target, job, folder identity and guard refuse one at a time.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary trees and starts no process.
 */
export function test_runtimebuildcache_parks_only_what_its_own_run_built(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsx-park-request-");
  const store = path.join(root, "store");
  const pending = `${"b".repeat(64)}.pending`;
  interface Attempt {
    run: string;
    request: RuntimeBuildCache.ParkRequest;
    recorded: boolean;
    store?: string;
    runDir?: string;
    refuses?: string;
  }
  let sequence = 0;
  /** Whether a request valid but for `change` moved its outputs. */
  const parks = (change?: (attempt: Attempt) => void): boolean => {
    const run = path.join(root, `run-${++sequence}`);
    const outputs = path.join(
      run,
      "deps",
      "a".repeat(16),
      `gen-${"c".repeat(32)}`,
    );
    const attempt: Attempt = {
      run,
      request: {
        outputs,
        parked: path.join(store, pending, `1-1-${crypto.randomUUID()}`),
        job: { format: "ttsx-runtime-parked-v3", emitDir: outputs },
      },
      recorded: true,
      store,
      runDir: run,
    };
    change?.(attempt);
    const { request } = attempt;
    fs.mkdirSync(request.outputs, { recursive: true });
    const output = path.join(request.outputs, "main.js");
    fs.writeFileSync(output, "built");
    const moved = RuntimeBuildCache.park(
      request,
      attempt.runDir,
      attempt.store,
      (directory) => directory !== attempt.refuses,
      attempt.recorded,
    );
    assert.equal(fs.existsSync(output), !moved);
    if (moved)
      assert.deepEqual(
        [
          fs.readFileSync(
            path.join(request.parked, "outputs", "main.js"),
            "utf8",
          ),
          JSON.parse(
            fs.readFileSync(path.join(request.parked, "job.json"), "utf8"),
          ),
        ],
        ["built", request.job],
      );
    else
      assert.equal(
        fs.existsSync(path.join(request.parked, "job.json")),
        false,
        "a refused request writes nothing",
      );
    return moved;
  };
  /** Put the outputs elsewhere, with a job that names them. */
  const from =
    (...segments: string[]) =>
    (attempt: Attempt): void => {
      attempt.request.outputs = path.join(attempt.run, ...segments);
      attempt.request.job = {
        format: "ttsx-runtime-parked-v3",
        emitDir: attempt.request.outputs,
      };
    };
  const to =
    (...segments: string[]) =>
    (attempt: Attempt): void => {
      attempt.request.parked = path.join(...segments);
    };

  assert.equal(parks(), true);
  const entry = from("fs", "0", "emit");
  assert.equal(
    parks((attempt) => {
      entry(attempt);
      attempt.recorded = false;
    }),
    true,
    "the launcher parks its own entry build",
  );

  const key = "a".repeat(16);
  const generation = `gen-${"c".repeat(32)}`;
  const address = `1-1-${crypto.randomUUID()}`;
  const rows: [name: string, change: (attempt: Attempt) => void][] = [
    ["an entry build named by a saved request", entry],
    ["another area", from("tmp", key, generation)],
    ["another project key", from("deps", "a", generation)],
    ["another generation name", from("deps", key, "gen-1")],
    ["a folder inside a generation", from("deps", key, generation, "lib")],
    ["another run", from("..", "other-run", "deps", key, generation)],
    [
      "a run spelled through its parent",
      (attempt) => {
        attempt.request.outputs = `${attempt.run}${path.sep}.${path.sep}deps${path.sep}${key}${path.sep}${generation}`;
        attempt.request.job = {
          format: "ttsx-runtime-parked-v3",
          emitDir: attempt.request.outputs,
        };
      },
    ],
    ["an address outside the store", to(root, pending, address)],
    ["an address below another", to(store, "deep", pending, address)],
    ["a container of another name", to(store, "b.pending", address)],
    ["an address of another name", to(store, pending, "build")],
    [
      "a carried build whose job is a folder",
      (attempt) => {
        attempt.request.carried = `${attempt.request.outputs}.parked-${crypto.randomUUID()}`;
        fs.mkdirSync(path.join(attempt.request.carried, "job.json"), {
          recursive: true,
        });
      },
    ],
    [
      "an occupied address",
      (attempt) => fs.mkdirSync(attempt.request.parked, { recursive: true }),
    ],
    [
      "a job of another format",
      (attempt) => {
        attempt.request.job = {
          format: "other",
          emitDir: attempt.request.outputs,
        };
      },
    ],
    [
      "a job of another build",
      (attempt) => {
        attempt.request.job = {
          format: "ttsx-runtime-parked-v3",
          emitDir: attempt.run,
        };
      },
    ],
    ["no job", (attempt) => (attempt.request.job = undefined)],
    ["no run", (attempt) => (attempt.runDir = undefined)],
    ["no store", (attempt) => (attempt.store = undefined)],
    ["a refused run", (attempt) => (attempt.refuses = attempt.run)],
    [
      "a refused address",
      (attempt) => (attempt.refuses = attempt.request.parked),
    ],
    [
      "refused outputs",
      (attempt) => (attempt.refuses = attempt.request.outputs),
    ],
    [
      "a refused folder inside the outputs",
      (attempt) => {
        attempt.refuses = path.join(attempt.request.outputs, "lib");
        fs.mkdirSync(attempt.refuses, { recursive: true });
      },
    ],
  ];
  for (const [name, change] of rows)
    ledger.row(name, () => assert.equal(parks(change), false));

  // 3. An entry build is known by its job and its folder, not by its path.
  type Saved = ReturnType<AuthoredRuntimeStore["saved"]>;
  const elsewhere = (plan: RuntimeBuildCache.ParkRequest): string =>
    path.join(
      path.dirname(path.dirname(plan.parked)),
      pending,
      path.basename(plan.parked),
    );
  const change =
    (edit: (plan: RuntimeBuildCache.ParkRequest) => object) =>
    ({ file, plan }: Saved): void =>
      fs.writeFileSync(file, JSON.stringify({ ...plan, ...edit(plan) }));
  const refuse = (
    name: string,
    adopt: boolean,
    damage: ((saved: Saved) => void) | null,
    /** Where the script lies after the damage. */
    kept: (outputs: string) => string = (outputs) => outputs,
  ): void =>
    ledger.row(`${adopt ? "an adopted" : "a fresh"} entry, ${name}`, () => {
      const authored = new AuthoredRuntimeStore();
      let emitDir = authored.entry("first");
      authored.request({ emitDir });
      if (adopt) {
        authored.park();
        emitDir = authored.entry("adopted");
        authored.request({ emitDir, delivery: "adopt" });
        assert.equal(authored.builds, 1);
      }
      const saved = authored.saved(emitDir);
      assert.ok(
        adopt ? saved.plan.launcherAdoption : saved.plan.replacement,
        "the request names its folder",
      );
      damage?.(saved);
      const { parked } = damage ? authored.saved(emitDir).plan : saved.plan;
      /** What stands at the place of the outputs, a link by itself. */
      const standing = () => {
        const { dev, ino } = fs.lstatSync(emitDir, { bigint: true });
        return { dev, ino, link: fs.lstatSync(emitDir).isSymbolicLink() };
      };
      const before = standing();
      authored.park();
      if (damage !== null) assert.deepEqual(standing(), before);
      assert.equal(fs.existsSync(parked), damage === null);
      if (damage === null) assert.equal(authored.parkedText(parked), "build 1");
      assert.equal(
        fs.existsSync(path.join(kept(emitDir), "main.js")),
        damage !== null,
      );
    });
  for (const adopt of [false, true]) {
    refuse("intact", adopt, null);
    refuse(
      "a job of another output",
      adopt,
      change((plan) => ({ job: { ...(plan.job as object), emitDir: root } })),
    );
    refuse(
      "the address of another build",
      adopt,
      change((plan) => ({ parked: elsewhere(plan) })),
    );
  }
  refuse(
    "no folder identity",
    false,
    change(() => ({ replacement: undefined })),
  );
  ledger.row("a fresh entry, a request saved in another run", () => {
    const authored = new AuthoredRuntimeStore();
    const { emitDir } = authored.request({ emitDir: authored.entry("first") });
    const { file, plan } = authored.saved(emitDir);
    const other = path.join(authored.system, "project", "other-run");
    fs.mkdirSync(path.join(other, "parks"), { recursive: true });
    fs.copyFileSync(file, path.join(other, "parks", path.basename(file)));
    authored.park(other);
    assert.ok(fs.existsSync(path.join(emitDir, "main.js")));
    assert.equal(fs.existsSync(plan.parked), false);
  });
  const held = (outputs: string): string => `${outputs}.held`;
  refuse(
    "another folder at its place",
    false,
    ({ plan: { outputs } }) => {
      fs.renameSync(outputs, held(outputs));
      fs.mkdirSync(outputs);
    },
    held,
  );
  refuse(
    "a link at its place",
    false,
    ({ plan: { outputs } }) => {
      fs.renameSync(outputs, held(outputs));
      fs.symlinkSync(held(outputs), outputs, "junction");
    },
    held,
  );
  const adoption = (
    edit: Partial<
      NonNullable<RuntimeBuildCache.ParkRequest["launcherAdoption"]>
    >,
  ) =>
    change((plan) => ({
      launcherAdoption: { ...plan.launcherAdoption!, ...edit },
    }));
  for (const [name, damage] of [
    ["another output", adoption({ outputIdentity: "0:0" })],
    ["another directory", adoption({ carriedIdentity: "0:0" })],
    ["another build", adoption({ key: "b".repeat(64) })],
    ["no adoption", change(() => ({ launcherAdoption: undefined }))],
    [
      "a job of other inputs",
      change((plan) => ({
        job: { ...(plan.job as object), identity: "other" },
      })),
    ],
    [
      "a directory no adoption names",
      (saved) => {
        const renamed = `${saved.plan.outputs}.taken`;
        fs.renameSync(saved.plan.carried!, renamed);
        change(() => ({ carried: renamed }))(saved);
      },
    ],
  ] as [string, (saved: Saved) => void][])
    refuse(name, true, damage);
  ledger.throwIfFailed("a store parked what its run did not build");
}
