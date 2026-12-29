import assert from "node:assert/strict";
import path from "node:path";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies the warning about source text that the disk does not hold reaches
 * the host's `notice`, from the delivery that compiles and from the cache.
 *
 * A host that shows the reports of the transform in its own form loses the one
 * that goes past it, and the user never learns that a plugin's rewrite was
 * dropped.
 *
 * 1. Deliver a rewritten module that compiles the project, and another one from
 *    the cache.
 * 2. Deliver both again: one generation tells of each module once.
 * 3. Edit the first module on disk and deliver it rewritten: the new generation
 *    tells of it again.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc runs whole over a real project, and the unit reads what the supplied hook receives.
 * @evidence contracts/testing.md#independent-expectations The delivered code is the literal marker and the text on disk. The unit chose which module is rewritten, so it knows the names that the warnings carry.
 * @evidence contracts/testing.md#distinguishing-cases The compiling delivery stands beside the cached one, a repeated delivery beside a new generation.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The compiler is supplied and no watch opens. Without the hook the text goes to stderr, which no unit replaces, so that default stays unasserted.
 */
export async function test_a_rewritten_module_is_reported_through_the_hosts_notice(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const notices: string[] = [];
  /** Deliver another text than the disk's, and name the modules reported. */
  const deliver = async (name: string) => {
    const result = await transformTtsc(
      project.file(name),
      "export const rewritten = true;\n",
      resolveOptions({ project: path.join(project.root, "tsconfig.json") }),
      undefined,
      project.cache,
      { notice: (text) => void notices.push(text) },
    );
    assert.equal(result?.code, `/* compiled */ ${project.read(name)}`);
    return {
      compiles: project.asked().length,
      reported: notices
        .splice(0)
        .map((text) => /^ttsc: (.*) reached ttsc with text/.exec(text)?.[1]),
    };
  };
  try {
    assert.deepEqual(
      await deliver("a.ts"),
      { compiles: 1, reported: ["src/a.ts"] },
      "the compiling delivery tells the host",
    );
    assert.deepEqual(
      await deliver("b.ts"),
      { compiles: 0, reported: ["src/b.ts"] },
      "the cached delivery tells the host",
    );
    for (const name of ["a.ts", "b.ts"])
      assert.deepEqual(
        await deliver(name),
        { compiles: 0, reported: [] },
        `${name} was reported already`,
      );

    project.write("a.ts", "export const a = 22;\n");
    assert.deepEqual(
      await deliver("a.ts"),
      { compiles: 1, reported: ["src/a.ts"] },
      "a new generation reports again",
    );
  } finally {
    project.release();
  }
}
