import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { answerCommands } from "../../internal/answerCommands";
import { authorRuntimeBuild } from "../../internal/authorRuntimeBuild";

/**
 * Verifies the observations of a build come from the trace of its own compile,
 * and from a trace before the compile only where that one proves nothing.
 *
 * The compile lists its files anyway, so its trace saves a second start of the
 * compiler. It is read after the program ran, and then a clock must show that
 * no input moved meanwhile.
 *
 * 1. Give a parked build back the observations it carried, and no others.
 * 2. Read the trace of a run after it, while the program writes beside its project
 *    (samchon/ttsc#2897).
 * 3. Move an input after the clock, and take the clock away: the next build asks
 *    before its compile. So does one whose request names a language
 *    (samchon/ttsc#2914).
 * 4. Fail that question in each way, and edit a source.
 *
 * @evidence contracts/testing.md#behavioral-verification The production proof owner of a real project records, parks and replays; an authored compiler answers its commands.
 * @evidence contracts/testing.md#independent-expectations Each state is written in the case or carried through JSON as a parked file is. The commands are compared with literal arguments.
 * @evidence contracts/testing.md#distinguishing-cases A native host, which reports its own reads, is never traced. A complete state differs from seven torn ones, a moved input from a missing clock, and four failed questions from an answered one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project. No compiler starts.
 */
export function test_a_build_is_proven_by_the_trace_of_its_own_compile(): void {
  const { root, compiler, at, resolve, create, nameOf, host } =
    authorRuntimeBuild();
  const source = at("src/main.ts");
  const passed: TtscBuildResult = {
    diagnostics: [],
    emittedSources: { [at("private/first/main.js")]: [source] },
    status: 0,
    stderr: "",
    stdout: "",
  };
  const checked = create()!;
  const hosted = create({}, host("transform", { emitObservations: true }))!;

  // 1. A native host reports its own reads, so only the compiler is traced.
  assert.equal(compiler.run(hosted.beforeBuild), undefined);
  assert.equal(typeof compiler.run(checked.beforeBuild), "function");
  const observations = { [source]: { fileExists: true } };
  const manifests = { [at("package.json")]: "projection" };
  const parked: [string, unknown, boolean, boolean][] = [
    ["no state", null, false, false],
    ["no observations", { observations: null, manifests }, false, false],
    ["a list of observations", { observations: [], manifests }, false, false],
    ["a trace without its clock", { trace: "" }, false, false],
    ["both", { observations, manifests }, true, true],
    ["no manifest", { observations, manifests: {} }, true, false],
    ["a list of manifests", { observations, manifests: [] }, true, false],
    ["a broken manifest", { observations, manifests: { a: 1 } }, true, false],
  ];
  for (const [name, state, observed, projected] of parked) {
    const recorded = checked.recordParked(passed, state);
    assert.deepEqual(
      [recorded.compilerObservations, recorded.manifestProjections],
      [observed ? observations : undefined, projected ? manifests : undefined],
      name,
    );
    assert.equal(checked.record(passed), passed, `${name}: used once`);
  }
  const own = { ...passed, compilerObservations: {} };
  assert.equal(
    checked.recordParked(own, { observations, manifests }),
    own,
    "a result keeps what its producer reported",
  );
  assert.deepEqual(compiler.taken(), [], "no compiler starts");

  // 2. A clock reference taken before the compile must show that no input
  // moved since.
  compiler.settle();
  const clocked = create()!;
  const marker = at(
    `cache/runtime-builds/pretrace-${crypto
      .createHash("sha256")
      .update(nameOf(clocked)!)
      .digest("hex")}`,
  );
  const library = path.join(path.dirname(compiler.binary), "lib.d.ts");
  const listing = [library, source, ""].join("\n");
  const report = compiler.run(clocked.beforeBuild)!;
  type State = { trace?: string; references: [string, string][] };
  report(listing, 1);
  assert.equal((clocked.parked() as State).trace, undefined, "a failed run");
  report(listing, 0);
  // The program runs now. It writes beside its config, and another one beside
  // the project.
  fs.writeFileSync(at("run.log"), "");
  fs.rmSync(fs.mkdtempSync(`${root}-beside-`), { recursive: true });
  // A parked state lies in a file until another process reads it.
  const state = JSON.parse(JSON.stringify(clocked.parked())) as State;
  const replayed = (result: TtscBuildResult): string | undefined =>
    checked.replay(result, at("private/first"));
  assert.equal(replayed(passed), "", "a result without observations");
  assert.deepEqual(
    checked.replaySteps!(passed, at("private/first")).next(),
    { done: true, value: "" },
    "nor does it have a step",
  );
  const proven = create()!.recordParked(passed, state);
  assert.equal(proven.compilerObservations?.[source]?.readFile?.ok, true);
  assert.equal(replayed(proven), undefined, "nothing moved");

  // 3.
  const moved = state.references.map(([device]) => [device, "0"]);
  assert.equal(
    clocked.recordParked(passed, { ...state, references: moved }),
    passed,
    "an input moved after the reference",
  );
  assert.equal(fs.existsSync(marker), false, "the next run can prove it");
  assert.equal(
    clocked.recordParked(passed, { ...state, references: [] }),
    passed,
    "no clock tells the time of this device",
  );
  assert.equal(fs.existsSync(marker), true, "nor will it in the next run");
  assert.equal(compiler.run(clocked.beforeBuild), undefined);
  const tracing = [
    "--listFilesOnly",
    "true",
    "--listEmittedFiles",
    "false",
    "--traceResolution",
    "true",
    "--locale",
    "en",
  ];
  assert.deepEqual(
    compiler.taken().map(({ args }) => args.slice(-8)),
    [tracing],
  );
  // A compiler told a language would trace in it, so it never traces its emit.
  const localized = { passthrough: ["--locale", "ko"] };
  const translated = create(localized, resolve(localized))!;
  assert.equal(typeof nameOf(translated), "string");
  assert.equal(compiler.run(translated.beforeBuild), undefined);
  assert.deepEqual(
    compiler
      .taken()
      .map(({ args }) => [args.includes("ko"), args.slice(-8)] as const),
    [[true, tracing]],
  );
  assert.equal(
    translated.record(passed).compilerObservations?.[source]?.readFile?.ok,
    true,
  );
  const asked = clocked.record(passed);
  assert.equal(asked.compilerObservations?.[source]?.readFile?.ok, true);
  assert.equal(replayed(asked), undefined);

  // 4.
  for (const reply of [
    { status: 1, stdout: listing },
    { signal: "SIGKILL" as const, stdout: listing },
    { error: new Error("not started"), stdout: listing },
  ]) {
    answerCommands(() => reply, clocked.beforeBuild);
    assert.equal(clocked.record(passed), passed, "no answer, no observations");
  }
  answerCommands(() => {
    throw new Error("the command could not be set up");
  }, clocked.beforeBuild);
  assert.equal(clocked.record(passed), passed, "nor after a failed setup");
  fs.writeFileSync(source, "export const value = 2;\n");
  assert.equal(replayed(asked), source, "the source moved");
}
