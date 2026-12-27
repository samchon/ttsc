import assert from "node:assert/strict";
import path from "node:path";

import { SourcePackageArtifacts } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePackageArtifacts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that one plugin build uses one environment under its Go cache lease.
 *
 * 1. Count copies of the supplied variables and inspect the package check.
 * 2. Verify the ordinary build uses that environment unchanged.
 * 3. Switch the cache and the explicit SDK root and prepare another build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build selection performs its real artifact fallback with supplied variables and a temporary SDK layout.
 * @evidence contracts/testing.md#independent-expectations The authored cache paths, SDK root and caller's existing cache program must reach the build together.
 * @evidence contracts/testing.md#distinguishing-cases Missing and explicit SDK roots, two leases and a changed caller separate sharing within a build from stale reuse across builds.
 * @evidence contracts/testing.md#execution-ownership The unit starts no executable. Package verification observes its argument and the ordinary cache needs no helper.
 */
export function test_go_build_environment_is_shared_within_one_lease(): void {
  const cwd = TestProject.createProject({ "src/runtime/marker": "" });
  const source: NodeJS.ProcessEnv = { GOCACHEPROG: "caller", GOCACHE: "outer" };
  let copies = 0;
  const env = new Proxy(source, {
    ownKeys(target) {
      ++copies;
      return Reflect.ownKeys(target);
    },
  });
  for (const cache of ["one", "two"]) {
    copies = 0;
    const goBuildCacheRoot = path.join(cwd, cache);
    let checked: NodeJS.ProcessEnv | undefined;
    const result = SourcePackageArtifacts.forBuild(
      {
        artifactRoot: cwd,
        cwd,
        entry: "./cmd/plugin",
        env,
        goBinary: path.join(cwd, "bin", "go"),
        goBuildCacheRoot,
        key: "key",
        pluginName: "plugin",
        projectRoot: cwd,
        ttscVersion: "1.0.0",
      },
      (environment) => {
        checked = environment;
      },
    );
    assert.equal(copies, 1);
    assert.equal(result.env, checked);
    assert.equal(result.artifacts?.env, checked);
    assert.equal(result.recording, null);
    assert.equal(result.env.GOCACHE, goBuildCacheRoot);
    assert.equal(result.env.GOCACHEPROG, "caller");
    assert.equal(result.env.GOWORK, "auto");
    assert.equal(result.env.GOROOT, cache === "one" ? cwd : "explicit");
    assert.equal(source.GOCACHE, "outer");
    assert.equal(source.GOWORK, undefined);
    source.GOROOT = "explicit";
  }
}
