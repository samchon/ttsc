import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { transformProject } from "../../../../../packages/unplugin/src/core/transform/generation/transformProject";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import type { TtscProjectRegistration } from "../../../../../packages/unplugin/src/core/transform/watch/TtscProjectRegistration";
import { captureRecoveryTreeDigest } from "../../../../../packages/unplugin/src/core/transform/watch/captureRecoveryTreeDigest";
import { notifyFailedGenerationInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyFailedGenerationInputs";
import { prepareProjectRecordDirectories } from "../../../../../packages/unplugin/src/core/transform/watch/prepareProjectRecordDirectories";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies a capture compares the project before and after its compile, repeats
 * the compile exactly when the comparison needs it, and keeps what it learned.
 *
 * A compile that the project overtook answers for no state on the disk. One
 * that is repeated for a fact the first attempt already told costs every edit
 * of the session a second compile.
 *
 * 1. Change the configuration during a compile, and let a compile report another
 *    membership than the configuration promised.
 * 2. Overtake a compile that ends in diagnostics, and one that answers from a
 *    snapshot of its own.
 * 3. Hand over a text that the disk does not hold, and a declaration file.
 * 4. Report resolution candidates that do not exist, and create them.
 * 5. Refuse the end of a watch, and fail a compiler that is built from source.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc and transformProject run whole over a real project. The compiler, and the watch where a row needs one, are supplied.
 * @evidence contracts/testing.md#independent-expectations The delivered text is the literal marker and the text on disk. The number of compiles follows from the changes the row makes.
 * @evidence contracts/testing.md#distinguishing-cases A learned membership costs a second compile once and none after the next edit. A pass keeps an overtaken snapshot, and the next pass does not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary project, and no process, system watch or compiler starts.
 */
export async function test_capture_follows_what_its_compile_moved_or_taught(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [name, row] of [
    ["a configuration that changes", assertConfiguration],
    ["a reported membership", assertMembership],
    ["diagnostics that were overtaken", assertDiagnostics],
    ["a snapshot that was overtaken", assertSnapshot],
    ["a text the disk does not hold", assertDivergence],
    ["absent candidates", assertCandidates],
    ["a watch that cannot close", assertRefusedClose],
    ["a compiler built from source", assertCompilerSource],
  ] as const)
    await ledger.rowAsync(name, row);
  ledger.throwIfFailed("a capture did not follow its compile");
}

type Project = ReturnType<typeof createSuppliedCompilerProject>;

/** What the supplied compiler makes of the text on disk. */
const compiled = (project: Project, name: string): string =>
  `/* compiled */ ${project.read(name)}`;

const configOf = (project: Project): string =>
  path.join(project.root, "tsconfig.json");

async function assertConfiguration(): Promise<void> {
  const project = createSuppliedCompilerProject();
  // An overlay makes the compiler read a configuration written for it.
  const overlay = { compilerOptions: { strict: true } };
  let edits = 1;
  project.answer = async () => {
    if (edits-- > 0)
      fs.writeFileSync(
        configOf(project),
        '{"include":["src"],"compilerOptions":{"skipLibCheck":true}}',
      );
    return project.compiled();
  };
  try {
    for (const compiles of [2, 0]) {
      assert.equal(
        await project.request("a.ts", overlay),
        compiled(project, "a.ts"),
      );
      assert.equal(project.asked().length, compiles);
    }
  } finally {
    project.release();
  }
}

async function assertMembership(): Promise<void> {
  const project = createSuppliedCompilerProject();
  project.answer = async () => {
    const result = project.compiled();
    return {
      ...result,
      graph: {
        ...result.graph!,
        membership: {
          declarationDir: null,
          inputExtensions: [".ts"],
          outDir: null,
        },
      },
    };
  };
  try {
    await project.request("a.ts");
    assert.equal(project.asked().length, 2, "the first compile taught it");
    for (const text of ["22", "333"]) {
      project.write("a.ts", `export const a = ${text};\n`);
      assert.equal(await project.request("a.ts"), compiled(project, "a.ts"));
      assert.equal(project.asked().length, 1, "and no later one has to");
    }
  } finally {
    project.release();
  }
}

async function assertDiagnostics(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const failure = (): ITtscCompilerTransformation.IFailure => ({
    ...project.compiled(),
    type: "failure",
    diagnostics: [
      {
        category: "error",
        code: 2322,
        file: project.file("a.ts"),
        messageText: "supplied diagnostic",
      },
    ],
  });
  project.answer = async () => {
    const result = failure();
    project.write("b.ts", `${project.read("b.ts")}//\n`);
    return result;
  };
  try {
    await assert.rejects(project.request("a.ts"), /supplied diagnostic/);
    assert.equal(project.asked().length, 2, "the last attempt still tells");
    project.answer = async () => project.compiled();
    project.write("a.ts", "export const a = 'repaired';\n");
    assert.equal(await project.request("a.ts"), compiled(project, "a.ts"));
    assert.equal(project.asked().length, 1);
  } finally {
    project.release();
  }
}

async function assertSnapshot(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const before = compiled(project, "b.ts");
  let moves = 1;
  project.answer = async () => {
    const result = project.compiled();
    if (moves-- > 0) project.write("b.ts", "export const b = 'moved';\n");
    return {
      ...result,
      graph: { ...result.graph!, compilationSnapshot: `compile ${moves}` },
    };
  };
  try {
    beginTtscTransformBuild(project.cache);
    assert.equal(await project.request("a.ts"), compiled(project, "a.ts"));
    assert.equal(await project.request("b.ts"), before, "of one snapshot");
    assert.equal(project.asked().length, 1, "one compile answers the pass");
    beginTtscTransformBuild(project.cache);
    assert.equal(await project.request("b.ts"), compiled(project, "b.ts"));
    assert.equal(project.asked().length, 1, "the next pass compiles again");
  } finally {
    project.release();
  }
}

async function assertDivergence(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const deliver = (name: string) =>
    transformTtsc(
      project.file(name),
      "export const a = 'from another plugin';\n",
      resolveOptions({ project: configOf(project) }),
      undefined,
      project.cache,
    );
  try {
    assert.equal(await deliver("types.d.ts"), undefined);
    assert.equal(project.asked().length, 0, "a declaration has no output");
    assert.equal((await deliver("a.ts"))?.code, compiled(project, "a.ts"));
    assert.equal(project.asked().length, 1);
    const [generation] = project.cache.values();
    assert.deepEqual(
      [...((await generation!).reported?.divergence?.keys ?? [])],
      [project.file("a.ts")],
      "the user is told which module it was",
    );
  } finally {
    project.release();
  }
}

async function assertCandidates(): Promise<void> {
  type Listener = (event: string, file: string | null) => void;
  const watches = new Set<{ directory: string; emit: Listener }>();
  const project = createSuppliedCompilerProject({
    watch: (directory, emit) => {
      const watch = { directory, emit };
      watches.add(watch);
      return { close: () => void watches.delete(watch) };
    },
  });
  const outside = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-unplugin-candidate-")),
    "typed",
    "index.d.ts",
  );
  const inside = path.join(project.root, "node_modules", "typed", "index.d.ts");
  project.answer = async () => {
    const result = project.compiled();
    const absent = [inside, outside].filter((file) => !fs.existsSync(file));
    return {
      ...result,
      graph: {
        ...result.graph!,
        candidates: { "src/a.ts": absent },
        inputObservations: {
          ...result.graph!.inputObservations,
          ...Object.fromEntries(
            absent.map((file) => [file, { fileExists: false }]),
          ),
        },
      },
    };
  };
  const create = (file: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export {};\n");
  };
  const compiles = async (): Promise<number> => {
    assert.equal(await project.request("a.ts"), compiled(project, "a.ts"));
    return project.asked().length;
  };
  try {
    assert.equal(await compiles(), 1);
    assert.equal(await compiles(), 0, "both are still absent");
    create(outside);
    assert.equal(await compiles(), 1, "no watch hears the other directory");
    assert.equal(await compiles(), 0);
    create(inside);
    for (const watch of [...watches])
      if (watch.directory === project.root)
        watch.emit("rename", "node_modules");
    assert.equal(await compiles(), 1);
    assert.equal(await compiles(), 0);
  } finally {
    project.release();
  }
  // A generation is released in the turn after its cache let it go.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(watches.size, 0, "every watch ends with its generation");
}

async function assertRefusedClose(): Promise<void> {
  let refusals = 1;
  const project = createSuppliedCompilerProject({
    watch: () => ({
      close: () => {
        if (refusals-- > 0) throw new Error("the watch cannot close");
      },
    }),
  });
  try {
    beginTtscTransformBuild(project.cache);
    await assert.rejects(project.request("a.ts"), /the watch cannot close/);
    assert.equal(await project.request("a.ts"), compiled(project, "a.ts"));
    assert.equal(project.asked().length, 2, "the refused one is not kept");
  } finally {
    project.release();
  }
}

async function assertCompilerSource(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const compiler = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unplugin-compiler-"),
  );
  const main = path.join(compiler, "main.go");
  fs.writeFileSync(main, "package main\n");
  const before = captureRecoveryTreeDigest(compiler);
  const file = project.file("a.ts");
  const tsconfig = configOf(project);
  const cached = await transformProject({
    aliasPaths: {},
    compilerEnvironment: resolveCompilerEnvironment(undefined, {
      ...process.env,
      TTSC_TSGO_SOURCE: compiler,
    }),
    compilerOptions: {},
    currentFile: file,
    currentSource: project.read("a.ts"),
    filesystem: {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      compile: async () => {
        fs.appendFileSync(main, "// repaired while it failed\n");
        return { type: "exception", error: new Error("the build failed") };
      },
    },
    projectRoot: project.root,
    retainNotifications: false,
    retainProjectMembership: false,
    trackProjectMembership: false,
    tsconfig,
  });
  assert.deepEqual(cached.failedCompilerSource, {
    digest: before,
    file: compiler,
  });
  assert.deepEqual(cached.externalInputPaths, [compiler]);

  const registered: TtscProjectRegistration[] = [];
  let withheld = 0;
  const hooks = {
    markVolatile: () => void ++withheld,
    project: {
      register: (registration: TtscProjectRegistration) =>
        void registered.push(registration),
      toolDirectory: path.join(project.root, ".ttsc"),
    },
  };
  const selection = {
    consulted: [],
    filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
    tsconfig,
  };
  prepareProjectRecordDirectories(hooks.project);
  notifyFailedGenerationInputs(hooks, cached, file, selection);
  assert.equal(registered.length, 1);
  assert.equal(withheld, 0);
  const record = readProjectRecordFile(registered[0]!.record);
  assert.deepEqual(record?.recoveryTree, { digest: before, file: compiler });
  assert.equal(record?.inputs[compiler], undefined, "it is told once");
  // Nothing can prove a fresh-only failure again, so no cache may keep it.
  notifyFailedGenerationInputs(
    hooks,
    { ...cached, authority: GenerationAuthority.FRESH_SINGLE },
    file,
    selection,
  );
  assert.equal(registered.length, 1);
  assert.equal(withheld, 1);
}
