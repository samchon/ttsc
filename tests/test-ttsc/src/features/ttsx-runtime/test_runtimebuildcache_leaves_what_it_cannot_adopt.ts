import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** One request against a prepared store. */
interface Options {
  /** The run publishes before it returns, instead of parking. */
  inline?: boolean;
  /** The input of every earlier build moved. */
  moved?: boolean;
  /** The producer names no source of its outputs. */
  sourceless?: boolean;
}

/**
 * Verifies a damaged build in a managed store neither answers a request nor
 * seeds one.
 *
 * Another process may still own a folder of a managed store. The cache must
 * pass it by, and a seed taken from it would mix two builds.
 *
 * 1. Park a build and replace its job, its proof or its address. Require a build
 *    of the run's own.
 * 2. Move the input and ask an intact build for a seed, then one without sources.
 * 3. Do the same with a stored record and its bundle.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache parks, stores, seeds and adopts real folders, and each request reads its script.
 * @evidence contracts/testing.md#independent-expectations The producer numbers its builds, so the text tells whose output was served. A changed job gets a checksum computed here.
 * @evidence contracts/testing.md#distinguishing-cases The intact build is adopted, and it seeds after its input moved. Each other row changes one member, one file type or one address.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process.
 */
export function test_runtimebuildcache_leaves_what_it_cannot_adopt(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-unadopted-"));
  const ledger = new TestFailureLedger();
  let sequence = 0;
  const prepare = (options: Options) => {
    const home = path.join(root, String(++sequence));
    const store = path.join(home, "runtime-builds");
    let builds = 0;
    const request = (change: Options = {}) => {
      const { inline, moved, sourceless } = { ...options, ...change };
      const runDir = path.join(home, "project", String(++sequence));
      const emitDir = path.join(runDir, "fs", "emit");
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      let publication: RuntimeBuildCache.Publication | undefined;
      let seeded = false;
      RuntimeBuildCache.run({
        directory: store,
        canChange: () => true,
        runDir,
        emitDir,
        incremental: true,
        identity: () => "request",
        admit: () => true,
        replay: (_result, original) =>
          moved && original !== emitDir ? "changed.ts" : undefined,
        recordParked: (parked) => parked,
        defer: inline ? undefined : (pending) => (publication = pending),
        build: (incremental) => {
          seeded = incremental!.seedEmit!() !== undefined;
          fs.writeFileSync(output, `build ${++builds}`);
          fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
          return {
            status: 0,
            stdout: "",
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            emittedSources: sourceless
              ? undefined
              : { [output]: [path.join(root, "main.ts")] },
          };
        },
      });
      const text = fs.readFileSync(output, "utf8");
      publication?.park();
      return { text, seeded };
    };
    const stored = (suffix: string): string => {
      const name = fs
        .readdirSync(store)
        .find((entry) => entry.endsWith(suffix));
      assert.ok(name, `the store holds no ${suffix}`);
      return path.join(store, name);
    };
    const parked = (): string => {
      const pending = stored(".pending");
      const [name, ...others] = fs.readdirSync(pending);
      assert.ok(name);
      assert.deepEqual(others, []);
      return path.join(pending, name);
    };
    return { request, stored, parked };
  };
  const folderInPlaceOf = (file: string): void => {
    fs.rmSync(file);
    fs.mkdirSync(file);
  };
  const job =
    (change: (value: any) => void) =>
    (parked: string): void => {
      const file = path.join(parked, "job.json");
      const { checksum: _former, ...value } = JSON.parse(
        fs.readFileSync(file, "utf8"),
      );
      change(value);
      const checksum = crypto
        .createHash("sha256")
        .update(JSON.stringify(value))
        .digest("hex");
      fs.writeFileSync(file, JSON.stringify({ ...value, checksum }));
    };

  // 1. and 2. A parked build.
  const parks: [
    name: string,
    damage: (parked: string) => void,
    expected: { text: string; seeded?: boolean },
    options?: Options,
  ][] = [
    ["an intact build", () => {}, { text: "build 1", seeded: false }],
    [
      "a job with a new checksum",
      job(() => {}),
      { text: "build 1", seeded: false },
    ],
    [
      "a folder in place of the job",
      (parked) => folderInPlaceOf(path.join(parked, "job.json")),
      { text: "build 2", seeded: false },
    ],
    [
      "no job",
      (parked) => fs.rmSync(path.join(parked, "job.json")),
      { text: "build 2", seeded: false },
    ],
    [
      "a list of environment inputs",
      job((value) => (value.result.environmentInputs = [])),
      { text: "build 2" },
    ],
    [
      "a number as an environment input",
      job((value) => (value.result.environmentInputs = { MODE: 1 })),
      { text: "build 2" },
    ],
    [
      "the plain value of an environment input",
      job((value) => (value.result.environmentInputs = { MODE: "on" })),
      { text: "build 2" },
    ],
    [
      "an address no run makes",
      (parked) =>
        fs.renameSync(parked, path.join(path.dirname(parked), "foreign")),
      { text: "build 2" },
    ],
    [
      "a moved input",
      () => {},
      { text: "build 2", seeded: true },
      { moved: true },
    ],
    [
      "a moved input and no sources",
      () => {},
      { text: "build 2", seeded: false },
      { moved: true, sourceless: true },
    ],
  ];
  for (const [name, damage, expected, options] of parks)
    ledger.row(`parked: ${name}`, () => {
      const store = prepare({ sourceless: options?.sourceless });
      store.request();
      damage(store.parked());
      const { text, seeded } = store.request(options);
      assert.deepEqual({ text, seeded }, { seeded, ...expected });
    });

  // 3. A stored build, whose record and bundle are separate files.
  const records: [
    name: string,
    damage: ".json" | ".bundle" | undefined,
    expected: { text: string; seeded?: boolean },
    options?: Options,
  ][] = [
    ["an intact build", undefined, { text: "build 1", seeded: false }],
    [
      "a folder in place of the record",
      ".json",
      { text: "build 2", seeded: false },
    ],
    [
      "a folder in place of the bundle",
      ".bundle",
      { text: "build 2", seeded: false },
    ],
    [
      "a moved input",
      undefined,
      { text: "build 2", seeded: true },
      { moved: true },
    ],
    [
      "a moved input and no sources",
      undefined,
      { text: "build 2", seeded: false },
      { moved: true, sourceless: true },
    ],
  ];
  for (const [name, damage, expected, options] of records)
    ledger.row(`stored: ${name}`, () => {
      const store = prepare({ inline: true, sourceless: options?.sourceless });
      store.request();
      if (damage !== undefined) folderInPlaceOf(store.stored(damage));
      const { text, seeded } = store.request(options);
      assert.deepEqual({ text, seeded }, { seeded, ...expected });
    });
  ledger.throwIfFailed("The cache used or lost a build it could not adopt");
}
