import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TransformOutputSpill } from "../../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TtscTransformPredecessors } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformPredecessors";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { transformProject } from "../../../../../packages/unplugin/src/core/transform/generation/transformProject";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { markCachedSourceServed } from "../../../../../packages/unplugin/src/core/transform/validation/markCachedSourceServed";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { reproveProjectWalkAuthority } from "../../../../../packages/unplugin/src/core/transform/validation/reproveProjectWalkAuthority";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies each kind of generation serves, and is kept for, what it proved.
 *
 * Six flags of a generation tell together what it may be used for, and most of
 * their combinations mean nothing. This table lists every combination that a
 * compile can end in. A flag that is set or read wrongly serves stale output,
 * or compiles again for every module.
 *
 * 1. End a compile in each way: proven, overtaken, unobserved, failed and thrown.
 * 2. Assert the flags that are set.
 * 3. Ask for a module twice in the pass of the compile, then in the next pass and
 *    without one.
 * 4. Offer the generation as the base of the next compile, and its output to the
 *    file that takes large outputs out of memory.
 *
 * @evidence contracts/testing.md#behavioral-verification The whole retry loop runs over a real project, and the delivery check, the predecessor record and the spill are asked themselves. Only the compiler is supplied.
 * @evidence contracts/testing.md#independent-expectations Each row states what the compile proved. A state that was proven whole can be compared again at any time. One that was only read coherently answers each module of its own pass once, and a failed observation of a failure answers nobody.
 * @evidence contracts/testing.md#distinguishing-cases Overtaken output with and without a pass, unobserved success and failure, and proven success, failure and exception differ in one fact each.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Each row owns a temporary project, and no process, system watch or compiler starts.
 */
export async function test_every_kind_of_generation_serves_only_what_it_proved(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const kind of KINDS) await ledger.rowAsync(kind.name, () => check(kind));
  ledger.throwIfFailed("a generation serves something else than it proved");
}

type Project = ReturnType<typeof createSuppliedCompilerProject>;

type Flag = "configStateComplete" | "projectHeldStill";

const FLAGS: readonly Flag[] = ["configStateComplete", "projectHeldStill"];

interface Kind {
  name: string;
  answer(project: Project): ITtscCompilerTransformation;
  /** The pass of the compile, unless the host declares none. */
  epoch: 1 | undefined;
  authority: GenerationAuthority;
  flags: readonly Flag[];
  /** Whether it becomes the base of the next compile, and may be spilled. */
  kept: boolean;
  /** First and second request of the pass, the next pass, and no pass. */
  serves: readonly [boolean, boolean, boolean, boolean];
}

const STABLE: readonly Flag[] = ["configStateComplete", "projectHeldStill"];

const KINDS: readonly Kind[] = [
  {
    name: "a proven success",
    answer: (project) => large(project),
    epoch: 1,
    authority: GenerationAuthority.REUSABLE,
    flags: STABLE,
    kept: true,
    serves: [true, true, true, true],
  },
  {
    name: "a success overtaken in a pass",
    answer: (project) => overtaken(project),
    epoch: 1,
    authority: GenerationAuthority.SNAPSHOT_PASS,
    flags: ["configStateComplete"],
    kept: false,
    serves: [true, false, false, false],
  },
  {
    name: "a success overtaken without a pass",
    answer: (project) => overtaken(project),
    epoch: undefined,
    authority: GenerationAuthority.SNAPSHOT_SINGLE,
    flags: ["configStateComplete"],
    kept: false,
    serves: [false, false, false, false],
  },
  {
    name: "a success nobody observed",
    answer: (project) => ({
      ...large(project),
      observationsComplete: false as const,
    }),
    epoch: 1,
    authority: GenerationAuthority.FRESH_PASS,
    flags: STABLE,
    kept: false,
    serves: [true, false, false, false],
  },
  {
    name: "a proven failure",
    answer: (project) => failed(project),
    epoch: 1,
    authority: GenerationAuthority.REUSABLE,
    flags: STABLE,
    kept: false,
    serves: [true, true, true, true],
  },
  {
    name: "a failure nobody observed",
    answer: (project) => ({
      ...failed(project),
      observationsComplete: false as const,
    }),
    epoch: 1,
    authority: GenerationAuthority.FRESH_SINGLE,
    flags: STABLE,
    kept: false,
    serves: [false, false, false, false],
  },
  {
    name: "a failure overtaken in every attempt",
    answer: (project) => {
      const result = failed(project);
      move(project);
      return result;
    },
    epoch: 1,
    authority: GenerationAuthority.INCOMPLETE,
    flags: ["configStateComplete"],
    kept: false,
    serves: [false, false, false, false],
  },
  {
    name: "an exception",
    answer: () => ({ type: "exception", error: new Error("the host ended") }),
    epoch: 1,
    authority: GenerationAuthority.REUSABLE,
    flags: STABLE,
    kept: false,
    serves: [false, false, false, false],
  },
];

/** An output that is large enough to leave memory once it is kept. */
const large = (project: Project): ITtscCompilerTransformation.ISuccess => {
  const result = project.compiled();
  return {
    ...result,
    typescript: {
      ...result.typescript,
      "src/a.ts": "x".repeat(8 * 1024 * 1024),
    },
  };
};

const failed = (project: Project): ITtscCompilerTransformation.IFailure => ({
  ...large(project),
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

const move = (project: Project): void =>
  project.write("b.ts", `${project.read("b.ts")}//\n`);

/** An edit lands after a compiler with a snapshot of its own read the project. */
const overtaken = (project: Project): ITtscCompilerTransformation.ISuccess => {
  const result = large(project);
  move(project);
  return {
    ...result,
    graph: { ...result.graph!, compilationSnapshot: "the compile" },
  };
};

async function check(kind: Kind): Promise<void> {
  const project = createSuppliedCompilerProject();
  project.answer = async () => kind.answer(project);
  let cached: TtscCachedProjectTransform | undefined;
  try {
    const generation = (cached = await transformProject({
      aliasPaths: {},
      compilerEnvironment: resolveCompilerEnvironment(),
      compilerOptions: {},
      currentFile: project.file("a.ts"),
      currentSource: project.read("a.ts"),
      deliveryEpoch: kind.epoch,
      filesystem: transformFilesystem(project.cache),
      projectRoot: project.root,
      retainNotifications: false,
      retainProjectMembership: false,
      trackProjectMembership: false,
      tsconfig: path.join(project.root, "tsconfig.json"),
    }));
    assert.equal(
      generation.authority,
      kind.authority,
      "the authority that the compile ends in",
    );
    assert.deepEqual(
      FLAGS.filter((flag) => generation[flag] === true),
      kind.flags,
      "the stability flags that the compile ends in",
    );
    const unverifiedProjectTracker = {
      changes: new Set<string>(),
      changesOmitted: false,
      close: () => undefined,
      drained: true,
      failed: false,
      membershipChanged: false,
      mutated: false,
      unverified: true,
    };
    const reproven = reproveProjectWalkAuthority({
      ...generation,
      projectMutationTracker: unverifiedProjectTracker,
    });
    assert.equal(
      reproven,
      kind.kept ? true : undefined,
      "only a proven reusable success may reprove its project tracker",
    );

    const file = project.file("b.ts");
    const serves = (epoch: number | undefined): boolean => {
      const answer = matchesCachedSource(
        generation,
        file,
        project.read("b.ts"),
        epoch,
      );
      markCachedSourceServed(generation, file);
      return answer;
    };
    assert.deepEqual(
      [serves(1), serves(1), serves(2), serves(undefined)],
      kind.serves,
      "the pass, the pass again, the next pass, no pass",
    );

    TtscTransformPredecessors.record(project.cache, "project", generation);
    assert.equal(
      TtscTransformPredecessors.get(project.cache, "project") === generation,
      kind.kept,
      "the base of the next compile",
    );
    await TransformOutputSpill.retain(generation, () => true);
    const { result } = generation;
    assert.equal(
      result.type !== "exception" &&
        typeof Object.getOwnPropertyDescriptor(result.typescript, "src/a.ts")
          ?.get === "function",
      kind.kept,
      "the output that left memory",
    );
  } finally {
    if (cached !== undefined) disposeCachedTransform(cached);
    project.release();
  }
}
