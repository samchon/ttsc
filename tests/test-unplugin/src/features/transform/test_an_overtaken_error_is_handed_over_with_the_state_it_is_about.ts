import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { projectMembershipDigest } from "../../../../../packages/unplugin/src/core/transform/project/projectMembershipDigest";
import type { TtscTransformHooks } from "../../../../../packages/unplugin/src/core/transform/watch/TtscTransformHooks";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { watchInputEvidenceMatchesDisk } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesDisk";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies an error that is told although the project moved is handed over with
 * the state it is about, so that its host finds the difference at once.
 *
 * With the state after the compile, a repair that landed during it counts as
 * known. Nothing asks again, and the error stays on the screen until the next
 * edit (samchon/ttsc#4035).
 *
 * 1. Let every compile of a project end in an error, and change one input after
 *    each compile has read it, until the error is told.
 * 2. Compare the state that a build host and a dev server are handed with the
 *    disk, and require exactly the changed input to differ in both.
 * 3. Let the project hold still, and require one compile after which nothing
 *    differs.
 * 4. Require no difference for an error of a project that held still. The error is
 *    a verdict on inputs that stay, so it is told again without a compile,
 *    until an edit.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc runs whole over a real project with a supplied compiler, and both channels of a host receive what it hands over.
 * @evidence contracts/testing.md#independent-expectations Each row names the input it changed after the last read. The recorded states are compared with the disk by the rule that a host uses.
 * @evidence contracts/testing.md#distinguishing-cases A read file is told from one that nobody reported, a file that left from a new one, and a dependency of a plugin from both. One file has its earlier text back, so only the compiler's own reading differs. A project that holds still differs in nothing and keeps its error, where the others compile again.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary project, and no compiler, host or system watch starts.
 */
export async function test_an_overtaken_error_is_handed_over_with_the_state_it_is_about(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [name, row] of [
    [
      "a file that the compiler read",
      (project) => ({
        overtake: (attempt) =>
          project.write("a.ts", `export const a = "save ${attempt}";\n`),
        changed: ["src/a.ts"],
      }),
    ],
    [
      "a file that got its earlier text back",
      (project) => {
        const text = project.read("a.ts");
        return {
          enter: () => project.write("a.ts", "export const a = broken;\n"),
          overtake: (attempt) => {
            project.write("a.ts", text);
            // The times alone show that somebody wrote here.
            fs.utimesSync(project.file("a.ts"), attempt, attempt);
          },
          changed: ["src/a.ts"],
        };
      },
    ],
    [
      "a compiler that reports no reads",
      (project) => ({
        error: () => ({
          type: "exception",
          error: new Error("supplied error"),
        }),
        overtake: (attempt) =>
          project.write("a.ts", `export const a = "save ${attempt}";\n`),
        changed: ["src/a.ts"],
      }),
    ],
    [
      "a file that left",
      (project) => {
        project.write("left1.ts", "export {};\n");
        project.write("left2.ts", "export {};\n");
        return {
          overtake: (attempt) => fs.rmSync(project.file(`left${attempt}.ts`)),
          changed: ["root files", "src/left2.ts"],
        };
      },
    ],
    [
      "a new file",
      (project) => ({
        overtake: (attempt) =>
          project.write(`new${attempt}.ts`, "export {};\n"),
        changed: ["root files"],
      }),
    ],
    [
      "a dependency that only a plugin reports",
      (project) => {
        const schema = path.join(
          TestProject.physicalPath(TestProject.tmpdir("ttsc-overtaken-")),
          "schema.json",
        );
        fs.writeFileSync(schema, "{}");
        return {
          // The first compile only teaches the name.
          attempts: 3,
          error: () => ({
            ...failed(project),
            dependencies: { "src/a.ts": [schema] },
          }),
          overtake: (attempt) =>
            fs.writeFileSync(schema, `{"save":${attempt}}`),
          changed: ["schema.json"],
        };
      },
    ],
    [
      "a project that holds still",
      () => ({ attempts: 1, overtake: () => {}, changed: [] }),
    ],
  ] as [name: string, row: (project: Project) => Row][])
    await ledger.rowAsync(name, () => assertRow(row));
  ledger.throwIfFailed("an overtaken error was handed over with a wrong state");
}

type Project = ReturnType<typeof createSuppliedCompilerProject>;

interface Row {
  /** Compiles until the error is told, two by default. */
  attempts?: number;

  /** The inputs that differ from the handed state once the error is told. */
  changed: readonly string[];

  /** A write that the compile still reads. */
  enter?: () => void;

  /** What the compile ends in; diagnostics with the graph by default. */
  error?: () => ITtscCompilerTransformation;

  /** A write after the compile has read, with the number of the compile. */
  overtake: (attempt: number) => void;
}

const failed = (project: Project): ITtscCompilerTransformation.IFailure => ({
  ...project.compiled(),
  type: "failure",
  diagnostics: [
    {
      category: "error",
      code: 2322,
      file: project.file("a.ts"),
      messageText: "supplied error",
    },
  ],
});

async function assertRow(define: (project: Project) => Row): Promise<void> {
  const project = createSuppliedCompilerProject();
  const row = define(project);
  const handed: Record<"record" | "server", readonly TtscWatchInput[]> = {
    record: [],
    server: [],
  };
  const hooks: TtscTransformHooks = {
    addWatchFiles: (inputs) => void (handed.server = inputs),
    membership: true,
    project: {
      register: ({ inputs }) => void (handed.record = inputs()),
      toolDirectory: path.join(project.root, "node_modules", ".tools"),
    },
  };
  let attempt = 0;
  project.answer = async () => {
    row.enter?.();
    const result = row.error?.() ?? failed(project);
    row.overtake(++attempt);
    return result;
  };
  try {
    await assert.rejects(project.request("a.ts", {}, hooks), /supplied error/);
    assert.equal(project.asked().length, row.attempts ?? 2);
    assert.deepEqual(
      {
        record: changedInputs(project.root, handed.record),
        server: changedInputs(project.root, handed.server),
      },
      { record: row.changed, server: row.changed },
      "what a host finds changed when the error is told",
    );
    project.answer = async () => project.compiled();
    if (row.changed.length === 0) {
      await assert.rejects(
        project.request("a.ts", {}, hooks),
        /supplied error/,
        "an error of unchanged inputs is told again",
      );
      assert.equal(project.asked().length, 0, "a kept error compiles nothing");
      project.write("a.ts", "export const a = repaired;\n");
    }
    await project.request("a.ts", {}, hooks);
    assert.equal(project.asked().length, 1, "one compile settles it");
    assert.deepEqual(changedInputs(project.root, handed.record), []);
  } finally {
    project.release();
  }
}

/**
 * The inputs whose recorded state is not the one on the disk. A host takes the
 * state of an input without a record now, so such an input never differs.
 */
function changedInputs(
  root: string,
  inputs: readonly TtscWatchInput[],
): string[] {
  assert.notEqual(inputs.length, 0, "a host is handed inputs");
  return inputs
    .flatMap(({ evidence, file }) => {
      const state = evidence?.state;
      if (evidence === undefined || state === undefined) return [];
      if (state.codec === "membership")
        return projectMembershipDigest(
          state.policy,
          collectProjectInputSnapshot(
            root,
            createHostPathIdentityContext(),
            DEFAULT_FILESYSTEM_OPERATIONS,
            undefined,
            { policy: state.policy },
          ).projectDirectories,
        ) === state.digest
          ? []
          : ["root files"];
      if (
        watchInputEvidenceMatchesDisk(
          file,
          evidence,
          DEFAULT_FILESYSTEM_OPERATIONS,
          root,
        )
      )
        return [];
      const name = path.relative(root, file).split(path.sep).join("/");
      return [name.startsWith("..") ? path.basename(file) : name];
    })
    .sort();
}
