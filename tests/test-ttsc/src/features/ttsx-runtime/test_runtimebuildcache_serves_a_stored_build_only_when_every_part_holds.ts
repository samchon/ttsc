import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/** A record's payload or a parked build's job. */
interface Entry {
  [field: string]: unknown;
  result: Record<string, unknown>;
}

/**
 * Verifies one broken part is enough to refuse a stored or a parked build.
 *
 * A record, its bundle and a parked job can each be torn independently.
 * Recompute checksums to reach the checks on the contents.
 *
 * 1. Store one build and serve an intact forgery of it without building.
 * 2. Damage a record or bundle and require a clean rebuild in both modes.
 * 3. Reject damaged parks for adoption and seeding. Preserve unfinished jobs.
 * 4. Reject bad verdicts, diagnostics, missing maps and false map listings.
 *
 * @evidence contracts/testing.md#behavioral-verification RuntimeBuildCache.run reads real records, bundles and parked jobs. The first decision, build callback and output bytes distinguish reuse from a rebuild.
 * @evidence contracts/testing.md#independent-expectations The fixture supplies output names and bytes, creates files exclusively and computes each forged checksum with SHA-256. It shares the archive writer, so it cannot detect matching format errors. A producer awaiting its final rename still owns the original directory and job bytes.
 * @evidence contracts/testing.md#distinguishing-cases A script has provenance, a map has only a listing and a refusal has no body. Missing files, directories, links, invalid verdicts and bad diagnostics each prevent reuse. Intact and forged listings share the same output population. The unfinished parks unit covers completing the delayed rename.
 * @evidence contracts/testing.md#execution-ownership The exported test-ttsc unit owns one temporary tree, runs its own cases and starts no process.
 */
export function test_runtimebuildcache_serves_a_stored_build_only_when_every_part_holds(): void {
  const root = TestProject.tmpdir("ttsx-stored-parts-");
  const outputs: [string, Buffer][] = [
    ["main.js", Buffer.from("console.log('built');")],
    ["main.js.map", Buffer.from('{"version":3}')],
  ];
  const names = outputs.map(([name]) => name);
  const checkOutputs = (directory: string): void => {
    assert.deepEqual(
      fs.readdirSync(directory).sort(),
      names,
      `unexpected outputs in ${directory}`,
    );
    for (const [name, bytes] of outputs)
      assert.deepEqual(fs.readFileSync(path.join(directory, name)), bytes);
  };
  let sequence = 0;
  /** Whether one request built, and the first decision it reported. */
  const request = (
    directory: string,
    mode: "store" | "bundle" | "park",
  ): { built: boolean; decision: string } => {
    const emitDir = path.join(root, `run-${++sequence}`, "emit");
    fs.mkdirSync(emitDir, { recursive: true });
    const decisions: string[] = [];
    let built = false;
    let publication: RuntimeBuildCache.Publication | undefined;
    const result = RuntimeBuildCache.run({
      directory,
      emitDir,
      bundle: mode === "bundle",
      incremental: mode === "park",
      identity: () => "request",
      replay: () => undefined,
      admit: () => true,
      recordParked: (parked) => parked,
      defer: mode === "park" ? (value) => (publication = value) : undefined,
      onDecision: ({ outcome, reason }) =>
        decisions.push(reason === undefined ? outcome : `${outcome} ${reason}`),
      build: (incremental): TtscBuildResult => {
        built = true;
        if (incremental !== undefined) {
          assert.equal(incremental.seedEmit!(), undefined);
          assert.deepEqual(fs.readdirSync(emitDir), []);
        }
        for (const [name, bytes] of outputs)
          fs.writeFileSync(path.join(emitDir, name), bytes, { flag: "wx" });
        return {
          status: 0,
          diagnostics: [],
          stdout: "",
          stderr: "",
          emittedSources: {
            [path.join(emitDir, "main.js")]: [path.join(root, "main.ts")],
          },
          ...(mode === "park"
            ? {
                emittedFiles: [path.join(emitDir, "main.js.map")],
                emittedSourceProofFailures: {
                  [path.join(emitDir, "unwritten.js")]: "no source",
                },
              }
            : {}),
          compilerObservations: {},
        };
      },
    });
    assert.equal(result.status, 0);
    assert.deepEqual(Object.keys(result.emittedSources ?? {}), [
      path.join(emitDir, "main.js"),
    ]);
    if (result.bundledOutputs === true)
      assert.deepEqual(fs.readdirSync(emitDir), [RuntimeEmitBundle.filename]);
    else checkOutputs(emitDir);
    publication?.park();
    return { built, decision: decisions[0]! };
  };

  // 1. One stored build, and a writer of forgeries with a valid checksum.
  const store = path.join(root, "store");
  assert.equal(request(store, "store").built, true);
  const stored = (extension: string): string =>
    path.join(
      store,
      fs.readdirSync(store).find((name) => name.endsWith(extension))!,
    );
  const record = stored(".json");
  const bundle = stored(".bundle");
  const intact = {
    record: fs.readFileSync(record, "utf8"),
    bundle: fs.readFileSync(bundle),
  };
  const [header, payload] = intact.record.split("\n") as [string, string];
  const archive = (files: [string, Buffer][], annex: string): void => {
    fs.rmSync(bundle);
    RuntimeEmitBundle.archive(bundle, files, annex);
  };
  const forge = (change: (entry: Entry) => object, files = outputs): void => {
    const text = JSON.stringify(change(JSON.parse(payload) as Entry));
    const hash = crypto.createHash("sha256").update(text).digest("hex");
    fs.writeFileSync(
      record,
      `${JSON.stringify({ ...JSON.parse(header), hash })}\n${text}`,
    );
    archive(files, hash);
  };
  const reset = (): void => {
    RuntimeEmitBundle.release();
    fs.rmSync(record, { force: true, recursive: true });
    fs.rmSync(bundle, { force: true, recursive: true });
    fs.writeFileSync(record, intact.record);
    fs.writeFileSync(bundle, intact.bundle);
  };
  const withResult =
    (change: object) =>
    (entry: Entry): object => ({
      ...entry,
      result: { ...entry.result, ...change },
    });
  // Its outputs are named below the same folder, so only the folder is wrong.
  const relative = (entry: Entry): object => ({
    ...withResult({
      emittedSources: {
        [path.join("emit", "main.js")]: [path.join(root, "main.ts")],
      },
    })(entry),
    emitDir: "emit",
  });

  // 2. The record and its bundle.
  const document = "miss document-validation-failed";
  const rows: [name: string, damage: () => void, decision: string][] = [
    ["an intact forgery", () => forge((entry) => entry), "reused"],
    ["no record", () => fs.rmSync(record), "miss document-missing"],
    [
      "a folder in place of the record",
      () => {
        fs.rmSync(record);
        fs.mkdirSync(record);
      },
      document,
    ],
    [
      "a payload that differs from its checksum",
      () => fs.appendFileSync(record, " "),
      document,
    ],
    [
      "a record of another format",
      () =>
        fs.writeFileSync(
          record,
          `${JSON.stringify({ ...JSON.parse(header), format: "other" })}\n${payload}`,
        ),
      document,
    ],
    [
      "a record without a payload",
      () => fs.writeFileSync(record, header),
      document,
    ],
    [
      "a record of another request",
      () => forge((entry) => ({ ...entry, identity: "other" })),
      document,
    ],
    [
      "a record without its output folder",
      () => forge((entry) => ({ ...entry, emitDir: undefined })),
      document,
    ],
    ["a relative output folder", () => forge(relative), document],
    [
      "an output folder with a detour",
      () =>
        forge((entry) => ({
          ...entry,
          emitDir: `${entry.emitDir as string}${path.sep}.`,
        })),
      document,
    ],
    ["a failed build", () => forge(withResult({ status: 1 })), document],
    [
      "a failed check with outputs",
      () => forge(withResult({ checkFailed: true })),
      document,
    ],
    [
      "a build without outputs",
      () => forge(withResult({ emittedSources: undefined }), []),
      document,
    ],
    [
      "an owned output the bundle lacks",
      () => forge((entry) => entry, outputs.slice(1)),
      document,
    ],
    ["no bundle", () => fs.rmSync(bundle), document],
    ["another record's bundle", () => archive(outputs, "other"), document],
    [
      "a damaged output",
      () => {
        const bytes = Buffer.from(intact.bundle);
        bytes.writeUInt8(bytes.at(-1)! ^ 1, bytes.length - 1);
        fs.writeFileSync(bundle, bytes);
      },
      "miss output-restoration-failed",
    ],
  ];
  for (const mode of ["store", "bundle"] as const)
    for (const [name, damage, decision] of rows) {
      reset();
      damage();
      assert.deepEqual(
        request(store, mode),
        { built: decision !== "reused", decision },
        `${name}, ${mode}`,
      );
    }

  // 3. A parked build and its job.
  const job =
    (change: (entry: Entry) => object) =>
    (parked: string): void => {
      const file = path.join(parked, "job.json");
      const entry = JSON.parse(fs.readFileSync(file, "utf8")) as Entry;
      delete entry.checksum;
      const changed = change(entry);
      const checksum = crypto
        .createHash("sha256")
        .update(JSON.stringify(changed))
        .digest("hex");
      fs.writeFileSync(file, JSON.stringify({ ...changed, checksum }));
    };
  const removeMap = (parked: string) =>
    fs.unlinkSync(path.join(parked, "outputs", "main.js.map"));
  // Removing a map fails the stamp check before the listing check (#3295).
  const listAbsentMap = job((entry) =>
    withResult({
      emittedFiles: [path.join(entry.emitDir as string, "absent.js.map")],
    })(entry),
  );
  const diagnostic = {
    file: null,
    category: "warning",
    code: "plugin",
    messageText: "message",
  };
  const malformed: [string, object][] = [
    ["an invalid verdict", { checkFailed: "true" }],
    ["a false presence flag", { checkFailed: false }],
    ["an invalid completion", { processCompletedNormally: 1 }],
    ["a missing diagnostic", { diagnostics: [diagnostic, null] }],
    ...[
      { file: 3 },
      { category: "invalid" },
      { code: null },
      { messageText: [] },
      { start: -1 },
      { length: 1.5 },
      { line: 0 },
      { character: "1" },
    ].map((part): [string, object] => [
      `invalid diagnostic ${Object.keys(part)[0]}`,
      { diagnostics: [{ ...diagnostic, ...part }] },
    ]),
  ];
  const parkedRows: [name: string, damage: (parked: string) => void][] = [
    ["an intact job", job((entry) => entry)],
    [
      "a missing script with build information",
      (parked) => {
        const output = path.join(parked, "outputs");
        fs.unlinkSync(path.join(output, "main.js"));
        fs.writeFileSync(path.join(output, ".ttsc.tsbuildinfo"), "{}");
      },
    ],
    ["a missing listed map", removeMap],
    ["a false map listing with intact outputs", listAbsentMap],
    [
      "a directory in place of the script",
      (parked) => {
        const file = path.join(parked, "outputs", "main.js");
        fs.unlinkSync(file);
        fs.mkdirSync(file);
      },
    ],
    [
      "a linked parent of an otherwise valid output",
      (parked) => {
        const other = path.join(root, "outside");
        fs.mkdirSync(other);
        fs.writeFileSync(path.join(other, "main.js"), "outside");
        fs.symlinkSync(other, path.join(parked, "outputs", "lib"), "junction");
        job((entry) =>
          withResult({
            emittedFiles: [
              path.join(entry.emitDir as string, "lib", "main.js"),
            ],
          })(entry),
        )(parked);
      },
    ],
    ["another format", job((entry) => ({ ...entry, format: "other" }))],
    ["another request", job((entry) => ({ ...entry, identity: "other" }))],
    ["no output folder", job((entry) => ({ ...entry, emitDir: undefined }))],
    ["a relative folder", job(relative)],
    ["a failed build", job(withResult({ status: 1 }))],
    ["a parked check claimed outputs", job(withResult({ checkFailed: true }))],
    ...malformed.map(([name, part]): [string, (parked: string) => void] => [
      name,
      job(withResult(part)),
    ]),
    [
      "an output outside its folder",
      job(
        withResult({ emittedSources: { [path.join(root, "outside.js")]: [] } }),
      ),
    ],
    ["no job", (parked) => fs.rmSync(path.join(parked, "job.json"))],
    [
      "a torn job",
      (parked) => fs.writeFileSync(path.join(parked, "job.json"), "{"),
    ],
  ];
  const park = (directory: string): string => {
    assert.equal(request(directory, "park").built, true);
    const pending = fs
      .readdirSync(directory)
      .filter((entry) => entry.endsWith(".pending"));
    assert.equal(pending.length, 1);
    return path.join(directory, pending[0]!);
  };
  const onePark = (pending: string, name: string, except?: string): string => {
    const parked = fs
      .readdirSync(pending)
      .map((entry) => path.join(pending, entry))
      .filter((entry) => entry !== except);
    assert.equal(parked.length, 1, `one parked build before ${name}`);
    return parked[0]!;
  };
  // The request that answers a row parks what the next row breaks.
  const directory = path.join(root, "parked");
  const pending = park(directory);
  for (const [name, damage] of parkedRows) {
    damage(onePark(pending, name));
    assert.equal(
      request(directory, "park").built,
      name !== "an intact job",
      name,
    );
  }
  // The producer writes the job before moving its outputs into place (#3520).
  const unfinished = onePark(pending, "no outputs");
  fs.rmSync(path.join(unfinished, "outputs"), { recursive: true });
  const identity = (file: string) => {
    const { dev, ino } = fs.lstatSync(file, { bigint: true });
    return { dev, ino };
  };
  const unfinishedJob = () => {
    assert.ok(
      fs.existsSync(unfinished),
      "replacement discarded the unfinished job",
    );
    assert.deepEqual(fs.readdirSync(unfinished), ["job.json"]);
    const file = path.join(unfinished, "job.json");
    return {
      directory: identity(unfinished),
      file: identity(file),
      bytes: fs.readFileSync(file),
    };
  };
  const original = unfinishedJob();
  assert.deepEqual(
    request(directory, "park"),
    { built: true, decision: "miss document-missing" },
    "no outputs",
  );
  assert.deepEqual(unfinishedJob(), original);
  const replacement = onePark(pending, "publication", unfinished);
  checkOutputs(path.join(replacement, "outputs"));
  assert.equal(
    fs.readFileSync(path.join(root, "outside", "main.js"), "utf8"),
    "outside",
  );
  // 4. A correct checksum cannot make invalid diagnostic data usable.
  for (const [name, part] of malformed) {
    reset();
    forge(withResult(part));
    assert.deepEqual(
      request(store, "store"),
      { built: true, decision: document },
      name,
    );
  }
  const rebuild = (directory: string): void => {
    assert.deepEqual(request(directory, "store"), {
      built: true,
      decision: "not-recorded cache-publication-io-or-output-failure",
    });
    assert.deepEqual(request(directory, "store"), {
      built: false,
      decision: "reused",
    });
  };
  removeMap(replacement);
  rebuild(directory);
  assert.deepEqual(fs.readdirSync(pending), [path.basename(unfinished)]);
  assert.deepEqual(unfinishedJob(), original);

  // Publishing omits the producer's listing, so check it before archiving.
  const valid = path.join(root, "valid-listing");
  park(valid);
  assert.deepEqual(request(valid, "store"), {
    built: false,
    decision: "recorded",
  });
  const listing = path.join(root, "listing");
  listAbsentMap(onePark(park(listing), "a false map listing"));
  rebuild(listing);
  RuntimeEmitBundle.release();
}
