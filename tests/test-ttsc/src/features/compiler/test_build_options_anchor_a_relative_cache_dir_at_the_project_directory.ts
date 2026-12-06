import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

import { normalizeTtscBuildOptions } from "../../../../../packages/ttsc/src/launcher/internal/normalizeTtscBuildOptions";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";

/**
 * Verifies a build anchors a relative `--cache-dir` at its `--cwd` project, not
 * at the directory the launcher started in.
 *
 * Build tools and workspace scripts start ttsc from directories other than the
 * project. A relative cache option resolved against the launcher's directory
 * would scatter caches by caller and miss the project's own cache.
 *
 * 1. Parse and normalize a build naming an absolute project and a relative cache.
 * 2. Contrast an absolute cache, an omitted cache and a relative project.
 *
 * @evidence contracts/testing.md#behavioral-verification The real argument parser feeds the launcher's normalization, and the resulting cache directory is compared with the project-anchored path.
 * @evidence contracts/testing.md#independent-expectations The project is a directory other than this process's working directory, so a launcher-anchored cache differs from the expected project-anchored one.
 * @evidence contracts/testing.md#distinguishing-cases A relative cache follows the project, an absolute cache keeps its spelling, an omitted cache stays undefined for the environment and default policy, and a relative project resolves first from the launcher's directory.
 * @evidence contracts/testing.md#execution-ownership Unit test: the parser and normalization run in this process on path text alone. `resolveCacheDir` and its own unit own the option grammar; source-build cache placement owns the default.
 */
export function test_build_options_anchor_a_relative_cache_dir_at_the_project_directory(): void {
  const project = path.join(os.tmpdir(), "ttsc-anchored-project");
  assert.notEqual(project, process.cwd());
  const normalize = (argv: string[]) =>
    normalizeTtscBuildOptions(parseTtscBuildArgs(argv));

  const relative = normalize(["--cwd", project, "--cache-dir", "cache"]);
  assert.equal(relative.cwd, project);
  assert.equal(relative.cacheDir, path.join(project, "cache"));

  const absolute = path.join(os.tmpdir(), "ttsc-absolute-cache");
  assert.equal(
    normalize(["--cwd", project, "--cache-dir", absolute]).cacheDir,
    absolute,
  );
  assert.equal(normalize(["--cwd", project]).cacheDir, undefined);

  const nested = normalize(["--cwd", "nested", "--cache-dir", "cache"]);
  assert.equal(nested.cwd, path.resolve("nested"));
  assert.equal(nested.cacheDir, path.resolve("nested", "cache"));
}
