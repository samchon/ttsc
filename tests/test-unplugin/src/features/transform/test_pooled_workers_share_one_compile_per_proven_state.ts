import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { shareTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/session/shareTtscTransformCache";
import { sharedCompileState } from "../../../../../packages/unplugin/src/core/transform/session/sharedCompileState";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies which compiles the workers of one host session share, and that a
 * worker never delivers a text its own files refute.
 *
 * A compile too many costs the whole project once per worker, and a wrongly
 * shared one serves a stale module in every worker. Each worker has its own
 * cache over the same files, and only the compiler is supplied.
 *
 * 1. Give the state key each input it must follow, and those it must ignore.
 * 2. Request from two workers at once, then after an edit and a config change, and
 *    after a change of an outside input that the state key does not name.
 * 3. End a compile in diagnostics, incompletely, in an exception and by throwing.
 * 4. Move the project during a compile, and withdraw a worker from the session.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc runs whole in several caches that share one real store; only the compiler behind them is supplied.
 * @evidence contracts/testing.md#independent-expectations Delivered texts are the literal marker and the text on disk. Request counts follow from which state some worker already compiled and proved.
 * @evidence contracts/testing.md#distinguishing-cases A shared success and shared diagnostics contrast with incomplete, exceptional and thrown endings. A named project change contrasts with an unnamed outside change, and a declared worker with a withdrawn one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project and store. No process, native watch or compiler starts.
 */
export async function test_pooled_workers_share_one_compile_per_proven_state(): Promise<void> {
  assertStateKey();
  await assertStates();
  await assertOutsideInput();
  await assertEndings();
}

/** The key follows what the walk recorded, in whatever order it did. */
function assertStateKey(): void {
  const directory = (name: string, signature: string, relevant = true) => ({
    path: name,
    relevant,
    signature,
  });
  type State = Parameters<typeof sharedCompileState>[0];
  const base: State = {
    directories: [directory("/p", "1"), directory("/p/src", "2")],
    hashes: { "src/a.ts": "a", "src/b.ts": "b" },
    tsconfigSignature: "config",
  };
  const key = sharedCompileState(base);
  assert.match(key, /^[0-9a-f]{32}$/);
  const same: Record<string, Partial<State>> = {
    "another order of files": { hashes: { "src/b.ts": "b", "src/a.ts": "a" } },
    "another order of directories": {
      directories: [...base.directories].reverse(),
    },
    "a directory without an admitted file": {
      directories: [...base.directories, directory("/p/dist", "3", false)],
    },
  };
  for (const [label, state] of Object.entries(same))
    assert.equal(sharedCompileState({ ...base, ...state }), key, label);
  const changes: Partial<State>[] = [
    { tsconfigSignature: "other" },
    { hashes: { "src/a.ts": "edited", "src/b.ts": "b" } },
    { hashes: { "src/a.ts": "a" } },
    { hashes: { "src/a.ts": "a", "src/c.ts": "b" } },
    { hashes: { "src/a.ts": "b", "src/b.ts": "a" } },
    { directories: [directory("/p", "1"), directory("/p/src", "4")] },
    { directories: [directory("/p", "1"), directory("/p/lib", "2")] },
    { directories: [directory("/p", "1")] },
  ];
  const keys = [
    key,
    ...changes.map((changed) => sharedCompileState({ ...base, ...changed })),
  ];
  assert.equal(new Set(keys).size, keys.length, "each change is another state");
}

async function assertStates(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const store = TestProject.tmpdir("ttsc-unplugin-pool-");
  try {
    const first = project.worker(store);
    const second = project.worker(store);
    assert.deepEqual(
      await Promise.all([first.request("a.ts"), second.request("b.ts")]),
      [
        "/* compiled */ export const a = 1;\n",
        "/* compiled */ export const b = 1;\n",
      ],
    );
    assert.equal(project.asked().length, 1, "two workers share one compile");
    assertReleased(store, 1);

    project.write("a.ts", "export const a = 22;\n");
    for (const worker of [second, first, project.worker(store)])
      assert.equal(
        await worker.request("a.ts"),
        "/* compiled */ export const a = 22;\n",
      );
    assert.equal(project.asked().length, 1, "and one compile of the edit");
    assertReleased(store, 2);

    // No walked source moved, so only the config text names this state.
    fs.writeFileSync(
      path.join(project.root, "tsconfig.json"),
      '{"include":["src"],"compilerOptions":{"strict":true}}',
    );
    await second.request("a.ts");
    await first.request("a.ts");
    assert.equal(project.asked().length, 1, "a config edit is another state");

    // The adopter proves the environment it would compile under.
    const variable = Object.keys(process.env).find(
      (name) => !/^(TEMP|TMP|TMPDIR|TTSC_.*)$/i.test(name) && process.env[name],
    )!;
    project.answer = async () => ({
      ...project.compiled(),
      environmentInputs: { [variable]: process.env[variable]! },
    });
    project.write("a.ts", "export const a = 333;\n");
    await first.request("a.ts");
    await second.request("a.ts");
    assert.equal(project.asked().length, 1, "the same environment adopts");

    // The project moves while the lock holder compiles.
    let moved = false;
    project.answer = async () => {
      const result = project.compiled();
      if (!moved) project.write("b.ts", "export const b = 4444;\n");
      moved = true;
      return result;
    };
    project.write("a.ts", "export const a = 55555;\n");
    await first.request("a.ts");
    assert.equal(project.asked().length, 2, "an overtaken compile is repeated");
    assert.equal(
      await second.request("b.ts"),
      "/* compiled */ export const b = 4444;\n",
      "and never shared",
    );
    assert.equal(project.asked().length, 0, "while its repetition is");

    // A withdrawn worker compiles for itself.
    project.answer = async () => project.compiled();
    const withdrawn = project.worker(store);
    shareTtscTransformCache(withdrawn.cache, undefined);
    await withdrawn.request("a.ts");
    assert.equal(project.asked().length, 1, "outside the session");
  } finally {
    project.release();
  }
}

async function assertOutsideInput(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const store = TestProject.tmpdir("ttsc-unplugin-pool-");
  const outside = path.join(
    fs.realpathSync.native(TestProject.tmpdir("ttsc-unplugin-outside-")),
    "schema.txt",
  );
  fs.writeFileSync(outside, "one");
  project.answer = async () => {
    const result = project.compiled();
    result.typescript["src/a.ts"] +=
      `/* ${fs.readFileSync(outside, "utf8")} */`;
    return { ...result, dependencies: { "src/a.ts": [outside] } };
  };
  const text = (schema: string) =>
    `/* compiled */ export const a = 1;\n/* ${schema} */`;
  try {
    const first = project.worker(store);
    const second = project.worker(store);
    assert.equal(await first.request("a.ts"), text("one"));
    assert.equal(
      project.asked().length,
      2,
      "an outside input is witnessed before the compile that is kept",
    );
    assert.equal(await second.request("a.ts"), text("one"));
    assert.equal(project.asked().length, 0, "an unchanged input adopts");

    // The project's state key is the same, and the publication is outdated.
    fs.writeFileSync(outside, "second");
    const third = project.worker(store);
    assert.equal(await third.request("a.ts"), text("second"));
    assert.ok(project.asked().length > 0, "the outdated compile is refuted");
    for (const worker of [first, second])
      assert.equal(await worker.request("a.ts"), text("second"));
    assert.equal(project.asked().length, 0, "and its replacement is shared");
    assertReleased(store, 1);
  } finally {
    project.release();
  }
}

async function assertEndings(): Promise<void> {
  type Project = ReturnType<typeof createSuppliedCompilerProject>;
  const failure = (project: Project) => ({
    ...project.compiled(),
    type: "failure" as const,
    diagnostics: [
      {
        category: "error" as const,
        code: 2322,
        file: project.file("a.ts"),
        messageText: "supplied diagnostic",
      },
    ],
  });
  for (const row of [
    { answer: failure, error: /supplied diagnostic/, shared: true },
    {
      answer: (project: Project) => ({
        ...failure(project),
        observationsComplete: false as const,
      }),
      error: /supplied diagnostic/,
      shared: false,
    },
    {
      answer: () => ({
        type: "exception" as const,
        error: new Error("supplied exception"),
      }),
      error: /supplied exception/,
      shared: false,
    },
    {
      answer: () => {
        throw new Error("supplied rejection");
      },
      error: /supplied rejection/,
      shared: false,
    },
  ]) {
    const project = createSuppliedCompilerProject();
    const store = TestProject.tmpdir("ttsc-unplugin-pool-");
    const label = String(row.error) + row.shared;
    try {
      project.answer = async () => row.answer(project);
      const first = project.worker(store);
      const second = project.worker(store);
      await assert.rejects(first.request("a.ts"), row.error, label);
      assert.ok(project.asked().length > 0, label);
      assertReleased(store, row.shared ? 1 : 0);
      await assert.rejects(second.request("a.ts"), row.error, label);
      assert.equal(project.asked().length === 0, row.shared, label);

      // The repair is another answer in every worker.
      project.answer = async () => project.compiled();
      project.write("a.ts", "export const a = 'repaired';\n");
      for (const worker of [first, second])
        assert.equal(
          await worker.request("a.ts"),
          "/* compiled */ export const a = 'repaired';\n",
          label,
        );
      assert.equal(project.asked().length, 1, label);
    } finally {
      project.release();
    }
  }
}

/** No worker holds a lock, and the store keeps this many publications. */
function assertReleased(store: string, publications: number): void {
  const entries = fs.readdirSync(store);
  assert.deepEqual(
    entries.filter((entry) => /\.(lock|tmp|retired)$/.test(entry)),
    [],
  );
  assert.equal(
    entries.filter((entry) => entry.endsWith(".json")).length,
    publications,
  );
}
