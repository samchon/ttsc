import assert from "node:assert/strict";
import path from "node:path";

import { ArtifactPattern } from "../../../../packages/graph/src/model/ArtifactPattern";

/** The project root every pattern below is resolved against. */
const CWD = path.resolve("/workspace/project");

/**
 * Verifies a declared pattern is translated into what it actually names.
 *
 * The artifact refresh watches paths before every graph request, so what a
 * pattern is taken to mean is a cost decision as much as a correctness one, and
 * the two failures pull in opposite directions.
 *
 * Reading a pattern as broader than it is makes the walk unbounded in the case
 * that looks most harmless: `*.md` has the project root for its fixed prefix,
 * so treating it as recursive states every file in the repository — before
 * every request. Reading it as narrower leaves declared documents unwatched,
 * which is the staleness this whole mechanism exists to remove.
 *
 * The `null` answer is the third reading: a pattern with no wildcard names one
 * file, and watching its parent directory instead would state every sibling to
 * learn about the one path that was declared.
 *
 * The end of a pattern tells which files count. Text that a matching path can
 * spell otherwise must not decide that (samchon/ttsc#2797).
 *
 * 1. Translate a recursive glob, a shallow one, a rootless one, and an exact path,
 *    and globs whose end is fixed in part or not at all.
 * 2. Assert each names the directory, the depth and the end its own syntax states.
 *
 * @evidence contracts/testing.md#behavioral-verification ArtifactPattern.watched returns the literal expected directory, recursion depth and fixed end for each declared pattern.
 * @evidence contracts/testing.md#independent-expectations Glob syntax makes double-star recursive, single-star shallow and an exact file a non-directory watch, and fixes the text after the last wildcard; expected paths use native path operations.
 * @evidence contracts/testing.md#distinguishing-cases Recursive, shallow, rootless, trailing double-star and exact-file patterns distinguish breadth and traversal depth. Alternatives, a class, a closing slash and a backslash each leave no fixed end.
 * @evidence contracts/testing.md#execution-ownership The named exported src/features entry calls authored operations through the unit loader; fixtures are in-memory and no installed artifact, native build or product process is needed.
 */
export function test_ttscgraph_artifacts_watch_what_a_pattern_actually_names(): void {
  const cases: {
    pattern: string;
    expected: { path: string; recursive: boolean; ends?: string[] } | null;
    why: string;
  }[] = [
    {
      expected: {
        path: path.join(CWD, "docs"),
        recursive: true,
        ends: [".MD"],
      },
      pattern: "docs/**/*.md",
      why: "a `**` pattern descends, so its whole tree is watched",
    },
    {
      expected: {
        path: path.join(CWD, "docs"),
        recursive: false,
        ends: [".MD"],
      },
      pattern: "docs/*.md",
      why: "a single `*` names one directory's files and must not descend",
    },
    {
      expected: { path: CWD, recursive: false, ends: [".MD"] },
      pattern: "*.md",
      why: "a pattern with no directory part names the project root, and reading it as recursive walks the entire repository per request",
    },
    {
      expected: {
        path: path.join(CWD, "docs"),
        recursive: true,
        ends: ["README.MD"],
      },
      pattern: "docs/**/./README.md",
      why: "a path does not spell the folder as the pattern does, nor always its case",
    },
    {
      expected: {
        path: path.join(CWD, "docs"),
        recursive: true,
        ends: ["Σ.MD"],
      },
      pattern: "docs/**/*ς.md",
      why: "both small sigmas have one upper case, whatever stands beside them",
    },
    ...[
      "docs/**/*.{md,mdx}",
      "docs/**/*.m[dt]",
      "docs/**/",
      "docs/**\\a.md",
    ].map((pattern) => ({
      expected: { path: path.join(CWD, "docs"), recursive: true },
      pattern,
      why: "a pattern without a fixed end counts every file",
    })),
    {
      expected: { path: path.join(CWD, "docs", "api"), recursive: true },
      pattern: "docs/api/**",
      why: "a trailing `**` still fixes its prefix as the directory to walk",
    },
    {
      expected: null,
      pattern: "docs/architecture.md",
      why: "a pattern with no wildcard names one file, not the directory holding it",
    },
  ];

  for (const item of cases) {
    const actual = ArtifactPattern.watched(item.pattern, CWD);
    assert.deepEqual(
      actual,
      item.expected,
      `${item.pattern}: ${item.why} — got ${JSON.stringify(actual)}`,
    );
  }
}
