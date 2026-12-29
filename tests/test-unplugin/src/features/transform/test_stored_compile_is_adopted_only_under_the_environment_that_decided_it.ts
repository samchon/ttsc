import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { captureTransformGeneration } from "../../../../../packages/unplugin/src/core/transform/generation/captureTransformGeneration";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies that a stored compile is taken only under the environment that
 * decided its output (samchon/ttsc#2746).
 *
 * The store outlives a session, so the next one can run under other variables.
 * It served the output of another compiler, and that of a plugin that had read
 * a variable without saying so. Comparing every variable for every project
 * would compile again in each new terminal instead.
 *
 * 1. Store a compile, and capture again under each changed variable.
 * 2. Do the same for a compile whose plugins do not declare their reads.
 * 3. Compare what a host's own cache is told about the same variables.
 *
 * @evidence contracts/testing.md#behavioral-verification The real capture claims, publishes and adopts in a real store. The compiler is supplied, and each row counts the requests for it.
 * @evidence contracts/testing.md#independent-expectations Each count follows from who reads the variable: ttsc, Node, a terminal or a plugin.
 * @evidence contracts/testing.md#distinguishing-cases A variable that selects the compiler against one of the terminal, a set one against a dropped one, declared reads against undeclared ones, and the names of the adapter and of a worker pool against the user's (samchon/ttsc#2819).
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project and store. Environments are arguments, and no process, compiler or native watch starts.
 */
export async function test_stored_compile_is_adopted_only_under_the_environment_that_decided_it(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const store = TestProject.tmpdir("ttsc-unplugin-environment-store-");
  const compiler = TestProject.tmpdir("ttsc-unplugin-compiler-source-");
  TestProject.writeFiles(compiler, { "main.go": "package main\n" });
  const base: NodeJS.ProcessEnv = {
    TERM_SESSION: "first",
    TTSC_CACHE_DIR: TestProject.tmpdir("ttsc-unplugin-environment-cache-"),
  };
  let compiles = 0;
  /** How many compiles a session under `changes` needs. */
  const capture = async (changes: NodeJS.ProcessEnv = {}): Promise<number> => {
    compiles = 0;
    const file = project.file("a.ts");
    const { result } = await captureTransformGeneration({
      aliasPaths: {},
      compilerEnvironment: { ...base, ...changes },
      compilerOptions: {},
      currentFile: file,
      currentSource: fs.readFileSync(file, "utf8"),
      filesystem: {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        compile: () => {
          compiles += 1;
          return project.answer();
        },
        watch: () => assert.fail("nothing is watched"),
      },
      projectRoot: project.root,
      retainNotifications: false,
      retainProjectMembership: false,
      session: store,
      trackProjectMembership: false,
      tsconfig: path.join(project.root, "tsconfig.json"),
    });
    assert.equal(result.type, "success");
    return compiles;
  };
  const publications = (): number =>
    fs.readdirSync(store).filter((entry) => entry.endsWith(".json")).length;

  try {
    // 1. Every plugin declares its reads, or there is none.
    const declaredLedger = new TestFailureLedger();
    for (const [label, changes, expected, stored] of [
      ["the first session", {}, 1, 1],
      ["the next one", {}, 0, 1],
      ["in another terminal", { TERM_SESSION: "second" }, 0, 1],
      ["with colors", { FORCE_COLOR: "1" }, 0, 1],
      ["in another pool", { TTSC_UNPLUGIN_TRANSFORM_SESSION: "x" }, 0, 1],
      ["after a restart", { TTSC_TRANSFORM_POOL: "/pools/2" }, 0, 1],
      ["with a compiler source", { TTSC_TSGO_SOURCE: compiler }, 1, 1],
      ["which is never stored", { TTSC_TSGO_SOURCE: compiler }, 1, 1],
      ["and dropped again", {}, 0, 1],
      ["with no compiler source named", { TTSC_TSGO_SOURCE: "" }, 1, 2],
      ["with another compiler", { TTSC_TSGO_BINARY: "/other" }, 1, 3],
      ["which is stored beside it", { TTSC_TSGO_BINARY: "/other" }, 0, 3],
      ["with other module loading", { NODE_OPTIONS: "--no-addons" }, 1, 4],
      ["and the first again", {}, 0, 4],
    ] as [string, NodeJS.ProcessEnv, number, number][]) {
      await declaredLedger.rowAsync(`declared: ${label}`, async () => {
        assert.equal(await capture(changes), expected, label);
        assert.equal(publications(), stored, `${label}: stored compiles`);
      });
    }
    declaredLedger.throwIfFailed("declared environment adoption rows failed");

    // 2. A plugin that may have read any of them.
    project.answer = async () => ({
      ...project.compiled(),
      environmentReadsUndeclared: true,
    });
    project.write("a.ts", "export const a = 22;\n");
    const undeclaredLedger = new TestFailureLedger();
    for (const [label, changes, expected] of [
      ["the first session", {}, 1],
      ["the next one", {}, 0],
      ["in another temporary directory", { TMPDIR: store }, 0],
      ["in another pool", { TTSC_UNPLUGIN_TRANSFORM_SESSION: "x" }, 0],
      ["after a restart", { TTSC_TRANSFORM_POOL: "/pools/2" }, 0],
      ["in the first worker of a pool", { JEST_WORKER_ID: "1" }, 0],
      ["in the second one", { JEST_WORKER_ID: "2" }, 0],
      ["in another terminal", { TERM_SESSION: "second" }, 1],
      ["which replaced the stored one", {}, 1],
      ["with a variable more", { MODE: "other" }, 1],
    ] as [string, NodeJS.ProcessEnv, number][]) {
      await undeclaredLedger.rowAsync(`undeclared: ${label}`, async () => {
        assert.equal(await capture(changes), expected, `undeclared, ${label}`);
      });
    }
    undeclaredLedger.throwIfFailed(
      "undeclared environment adoption rows failed",
    );
  } finally {
    project.release();
  }

  // 3. A record's identity, which another process of the host compares.
  const told = (changes: NodeJS.ProcessEnv = {}): string =>
    captureCompilerArguments({ ...base, ...changes }).identity;
  const recordLedger = new TestFailureLedger();
  for (const changes of [
    { NODE_OPTIONS: "--no-addons" },
    { FORCE_COLOR: "1" },
    { TTSC_METRO_OPTIONS: "{}" },
    { TERM_SESSION: "second" },
  ]) {
    recordLedger.row(`record identity ${JSON.stringify(changes)}`, () => {
      assert.equal(told(changes), told(), JSON.stringify(changes));
    });
  }
  recordLedger.throwIfFailed("record identity invariance rows failed");
  assert.notEqual(told({ TTSC_TSGO_SOURCE: compiler }), told());
}
