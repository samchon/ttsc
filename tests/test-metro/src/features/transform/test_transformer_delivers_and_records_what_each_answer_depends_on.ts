import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import type { MetroCacheStore } from "../../../../../packages/metro/src/core/MetroCacheStore";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  computeProjectFingerprint,
  prepareSnapshot,
  readSnapshotState,
} from "../../../../../packages/metro/src/core/fingerprint";
import {
  type TransformEvidence,
  WORKER_TRANSFORM_EVIDENCE_KEY,
  runWithTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import type { transform } from "../../../../../packages/metro/src/transformer";
import { createSuppliedCompilerProject } from "../../../../test-unplugin/src/internal/transform-project-cache/createSuppliedCompilerProject";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { FactPackFixture } from "../../internal/FactPackFixture";
import { TestMetroRuntime } from "../../internal/metro-runtime";

/**
 * Verifies what a worker hands Babel and what it records for every class of
 * compiler answer.
 *
 * Metro asks no plugin before it reuses a result. A delivery that loses one
 * input, one environment read or a volatile mark is reused while it is stale.
 *
 * 1. Deliver two modules from one generation with an input, an environment read
 *    and a source map of their own, then again in another worker. Compare every
 *    parameter but the source with what Metro gave.
 * 2. Store a result before a root file joins the project and one after it. Edit
 *    another module, then remove the root file, and ask for both each time.
 * 3. Deliver volatile modules, a module without output and a refused answer.
 * 4. Fail a compile, and deliver after its repair.
 *
 * @evidence contracts/testing.md#behavioral-verification The transformer runs whole over a real project, snapshot and upstream module; only the compile is supplied through the cache it delivers from.
 * @evidence contracts/testing.md#independent-expectations Delivered text is the literal marker and the source, the authored location comes from a hand-encoded map, and each recorded path and digest is authored beside the answer that names it.
 * @evidence contracts/testing.md#distinguishing-cases A module with an input of its own contrasts with its sibling, a first worker with a second, an edited module with an added and a removed one, one volatile module with a volatile generation, and an absent output with a refusal, a failure and its repair.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No compiler, Metro process or native watch starts.
 */
export async function test_transformer_delivers_and_records_what_each_answer_depends_on(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("two workers", assertRecords);
  await ledger.rowAsync("undeclared reads", assertUndeclaredReads);
  await ledger.rowAsync("a root file joins and leaves", assertRootFiles);
  await assertAnswers(ledger);
  await ledger.rowAsync("a failure and its repair", assertFailure);
  ledger.throwIfFailed("a worker delivered or recorded wrongly");
}

/** An undeclared plugin can observe a user variable that no file names. */
async function assertUndeclaredReads(): Promise<void> {
  const run = createRun();
  const { project } = run;
  const raw = FactPackFixture.createMemoryStore();
  const key = Buffer.from("undeclared");
  const open = (changes: NodeJS.ProcessEnv = {}) =>
    (
      wrapCacheStores([raw], project.root, undefined, undefined, {
        ...process.env,
        ...changes,
      }) as MetroCacheStore[]
    )[0]!;
  try {
    project.answer = async () => ({
      ...project.compiled(),
      environmentReadsUndeclared: true,
    });
    await run.worker(async (deliver) => {
      const { evidence } = await deliver("a.ts");
      await open().set(key, { [WORKER_TRANSFORM_EVIDENCE_KEY]: evidence });
    });
    assert.notEqual(await open().get(key), null);
    assert.notEqual(await open({ JEST_WORKER_ID: "other" }).get(key), null);
    assert.equal(await open({ USER_PLUGIN_PRIVATE: "changed" }).get(key), null);
    assert.notEqual(await open().get(key), null);
  } finally {
    project.release();
  }
}

const ABSENT = "TTSC_METRO_UNIT_ABSENT";
const NOTE = "assets/note.txt";
const A = "export const a = 1;\n";
const B = "export const b = 1;\n";

/** A project one Metro run was prepared and keyed for. */
function createRun() {
  const project = createSuppliedCompilerProject();
  TestProject.writeFiles(project.root, { [NOTE]: "note\n" });
  const runId = prepareSnapshot(project.root);
  computeProjectFingerprint({ projectRoot: project.root, runId });
  const upstream = path.join(
    TestProject.tmpdir("ttsc-metro-upstream-"),
    "upstream.cjs",
  );
  // Babel places the name at the printed text's line 1, column 28.
  fs.writeFileSync(
    upstream,
    `exports.transform = async ({ src, filename, ...rest }) => ({
      ast: {
        filename,
        loc: { end: { column: 29, line: 1 }, start: { column: 28, line: 1 } },
        src,
      },
      rest,
    });\n`,
  );
  return {
    note: path.join(project.root, NOTE),
    project,
    /** Run `body` in a worker of its own. */
    worker: (
      body: (
        deliver: (name: string) => Promise<{
          ast: { filename: string; loc: unknown; src: string };
          evidence: TransformEvidence;
          files: string[];
        }>,
      ) => Promise<void>,
    ): Promise<void> =>
      TestMetroRuntime.withTransformerEnv(
        { upstreamTransformer: upstream },
        (mod: { transform: typeof transform }) =>
          body(async (name) => {
            const slot: { evidence?: TransformEvidence } = {};
            const rest = {
              options: {
                hot: true,
                platform: "ios",
                projectRoot: project.root,
              },
              plugins: ["babel-plugin-foo"],
            };
            const output = await runWithTransformEvidence(slot, () =>
              mod.transform({
                ...rest,
                filename: `src/${name}`,
                src: project.read(name),
              }),
            );
            assert.deepEqual(
              (output as unknown as { rest: unknown }).rest,
              rest,
              "Babel takes every other parameter as Metro gave it",
            );
            assert.ok(slot.evidence, `${name} is recorded`);
            for (const input of slot.evidence.inputs)
              assert.ok(input.evidence, `${input.file} has its state`);
            return {
              ast: output.ast as {
                filename: string;
                loc: unknown;
                src: string;
              },
              evidence: slot.evidence,
              files: slot.evidence.inputs.map((input) => input.file),
            };
          }),
        runId,
        { generations: project.cache },
      ),
    /** Documents the workers of this run published. */
    documents: () =>
      fs
        .readdirSync(
          path.join(project.root, "node_modules/.cache/ttsc/metro/snapshot"),
        )
        .filter((name) => name.startsWith("graph-inputs.worker-")).length,
  };
}

async function assertRecords(): Promise<void> {
  const run = createRun();
  const { note, project } = run;
  try {
    project.answer = async () => ({
      ...project.compiled(),
      dependencies: { "src/a.ts": [NOTE] },
      environmentInputs: { [ABSENT]: null },
      sourceMaps: {
        "src/a.ts": {
          // Printed columns 15 and 28 are authored columns 0 and 13.
          mappings: "eAAA,aAAa",
          names: [],
          sources: ["a.ts"],
          sourcesContent: [A],
          version: 3,
        },
      },
    });
    const environment = {
      [ABSENT]: createHash("sha256").update("null").digest("hex"),
    };
    const config = path.join(project.root, "tsconfig.json");
    let first: TransformEvidence;
    await run.worker(async (deliver) => {
      const a = await deliver("a.ts");
      assert.deepEqual(a.ast, {
        filename: "src/a.ts",
        loc: { end: { column: 13, line: 1 }, start: { column: 13, line: 1 } },
        src: `/* compiled */ ${A}`,
      });
      assert.ok(a.files.includes(note), "the input the plugin reported");
      assert.ok(a.files.includes(config));
      assert.equal(a.files.includes(project.file("b.ts")), false);
      assert.deepEqual(a.evidence.environment, environment);
      assert.equal(a.evidence.volatile, undefined);
      assert.equal(
        project.asked().length,
        2,
        "a path only a plugin names is read before the compile that proves it",
      );

      const b = await deliver("b.ts");
      assert.deepEqual(b.ast, {
        filename: "src/b.ts",
        loc: { end: { column: 29, line: 1 }, start: { column: 28, line: 1 } },
        src: `/* compiled */ ${B}`,
      });
      assert.equal(b.files.includes(note), false, "no input of its own");
      assert.ok(b.files.includes(config));
      assert.deepEqual(b.evidence.environment, environment);
      assert.equal(project.asked().length, 0, "the project was compiled");
      first = a.evidence;
    });
    const recorded = readSnapshotState(project.root);
    assert.deepEqual(recorded?.projects, [], "the key walked the project");
    assert.equal(run.documents(), 0, "the results prove their inputs");

    await run.worker(async (deliver) => {
      assert.deepEqual((await deliver("a.ts")).evidence, first);
      assert.equal(project.asked().length, 0, "the project was compiled");
    });
    assert.equal(run.documents(), 0);
    assert.deepEqual(readSnapshotState(project.root), recorded);
  } finally {
    project.release();
  }
}

/**
 * One run keeps one static key. A root file that joins during the run is part
 * of the results stored after it, and of none stored before.
 */
async function assertRootFiles(): Promise<void> {
  const run = createRun();
  const { project } = run;
  const entries = new Map<string, string>();
  const [store] = wrapCacheStores(
    [
      {
        get: (key: Buffer) =>
          JSON.parse(entries.get(key.toString("hex")) ?? "null"),
        set: (key: Buffer, value: unknown) =>
          void entries.set(key.toString("hex"), JSON.stringify(value)),
      },
    ],
    project.root,
  ) as MetroCacheStore[];
  const held = async (): Promise<string[]> => {
    const names: string[] = [];
    for (const name of ["before", "after"])
      if ((await store!.get(Buffer.from(name))) !== null) names.push(name);
    return names;
  };
  try {
    await run.worker(async (deliver) => {
      const keep = async (name: string): Promise<void> => {
        const { evidence } = await deliver("a.ts");
        await store!.set(Buffer.from(name), {
          [WORKER_TRANSFORM_EVIDENCE_KEY]: evidence,
        });
      };
      await keep("before");
      assert.deepEqual(await held(), ["before"]);
      project.write("b.ts", "export const b = 22;\n");
      assert.deepEqual(await held(), ["before"], "an edit moves no root file");

      project.write("c.ts", "export const c = 1;\n");
      assert.deepEqual(await held(), [], "a root file joined");
      await keep("after");
      assert.deepEqual(await held(), ["after"]);
      fs.rmSync(project.file("c.ts"));
      assert.deepEqual(await held(), ["before"], "the root file left again");
    });
  } finally {
    project.release();
  }
}

async function assertAnswers(ledger: TestFailureLedger): Promise<void> {
  const rows: {
    name: string;
    answer: (
      compiled: ITtscCompilerTransformation.ISuccess,
    ) => ITtscCompilerTransformation;
    /** Text and volatility of `a.ts` and `b.ts`, or the refusal. */
    expected: [string, boolean][] | RegExp;
  }[] = [
    {
      name: "one volatile module",
      answer: (compiled) => ({ ...compiled, volatile: ["src/a.ts"] }),
      expected: [
        [`/* compiled */ ${A}`, true],
        [`/* compiled */ ${B}`, false],
      ],
    },
    {
      name: "a workspace every load must establish again",
      answer: (compiled) => ({ ...compiled, workspaceReplayRequired: true }),
      expected: [
        [`/* compiled */ ${A}`, true],
        [`/* compiled */ ${B}`, true],
      ],
    },
    {
      name: "a module the program does not print",
      answer: (compiled) => ({
        ...compiled,
        typescript: { "src/b.ts": compiled.typescript["src/b.ts"]! },
      }),
      expected: [
        [A, false],
        [`/* compiled */ ${B}`, false],
      ],
    },
    {
      name: "an observation the producer could not complete",
      answer: (compiled) => ({ ...compiled, observationsComplete: false }),
      expected: /requires an explicitly nonwatching host/,
    },
  ];
  for (const { name, answer, expected } of rows) {
    const run = createRun();
    const { project } = run;
    try {
      project.answer = async () => answer(project.compiled());
      await run.worker(async (deliver) => {
        if (expected instanceof RegExp) {
          await assert.rejects(deliver("a.ts"), expected, name);
          return;
        }
        for (const [index, file] of ["a.ts", "b.ts"].entries()) {
          const { ast, evidence } = await deliver(file);
          assert.deepEqual(
            [ast.src, evidence.volatile === true],
            expected[index],
            `${name}: ${file}`,
          );
        }
        assert.equal(run.documents(), 0, `${name}: only the result says so`);
      });
    } catch (cause) {
      ledger.add(new Error(name, { cause }));
    } finally {
      project.release();
    }
  }
}

async function assertFailure(): Promise<void> {
  const run = createRun();
  const { note, project } = run;
  try {
    await run.worker(async (deliver) => {
      project.answer = async () => ({
        ...project.compiled(),
        diagnostics: [
          {
            category: "error",
            code: 2322,
            file: note,
            messageText: "supplied diagnostic",
          },
        ],
        type: "failure",
      });
      await assert.rejects(deliver("a.ts"), /supplied diagnostic/);
      assert.equal(
        run.documents(),
        0,
        "a failure stores no result, so it leaves nothing to prove",
      );
      project.asked();

      project.answer = async () => project.compiled();
      project.write("a.ts", "export const a = 22;\n");
      const { ast, evidence } = await deliver("a.ts");
      assert.equal(ast.src, "/* compiled */ export const a = 22;\n");
      assert.equal(evidence.volatile, undefined);
      assert.equal(project.asked().length, 1);
    });
  } finally {
    project.release();
  }
}
