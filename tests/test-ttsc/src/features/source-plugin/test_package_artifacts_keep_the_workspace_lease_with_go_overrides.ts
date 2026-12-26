import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { prunePackageArtifactRoot } from "../../../../../packages/ttsc/src/plugin/internal/source/prunePackageArtifactRoot";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";
import { prepareSourcePackage } from "../../internal/prepareSourcePackage";

/**
 * Verifies a Go object override leaves the workspace artifact lease intact
 * (#3391).
 *
 * 1. Prepare a package with each override and attempt collection during use.
 * 2. Age the root before Go returns successfully or with an error.
 * 3. Check that only the disjoint workspace population was collected.
 * 4. Exercise explicit roots, disabled artifacts and a caller's cache program.
 *
 * @evidence contracts/testing.md#behavioral-verification The source builder and the artifact collector use real workspace directories while the fixture answers the helper and Go commands.
 * @evidence contracts/testing.md#independent-expectations An expired body must survive both commands but become collectible after either result. The caller keeps all external objects, including those under an overlapping path.
 * @evidence contracts/testing.md#distinguishing-cases Both overrides face forced maintenance. A disabled helper and an explicit workspace must leave the workspace coordination root absent.
 * @evidence contracts/testing.md#execution-ownership The unit owns every file and supplies all command responses in process. Only the product's lease workers renew real records.
 */
export function test_package_artifacts_keep_the_workspace_lease_with_go_overrides(): void {
  for (const key of ["GOCACHE", "TTSC_GO_CACHE_DIR"]) {
    for (const fail of [false, true]) {
      const fixture = new SourceBuildFixture();
      const { root, go } = fixture;
      fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "");
      const objects = path.join(root, "external");
      fs.mkdirSync(objects);
      const env = { ...prepareSourcePackage(fixture), [key]: objects };
      const cache = path.join(root, "node_modules", ".cache", "ttsc");
      const leases = path.join(cache, "go-build");
      const artifacts = path.join(cache, "package-artifacts");
      const body = path.join(artifacts, "body");
      const survived: string[] = [];
      const answer = go.reply;
      go.reply = (query) => {
        const command = query.args[0];
        if (command === "-root" || command === "build") {
          fs.mkdirSync(artifacts, { recursive: true });
          fs.writeFileSync(body, "in use");
          fs.writeFileSync(path.join(artifacts, ".last-used"), "0");
          prunePackageArtifactRoot(leases, artifacts, Date.now(), {
            force: true,
            startHeartbeat: () => ({ stop: () => undefined }),
          });
          if (fs.existsSync(body)) survived.push(command);
          if (command === "build") {
            assert.equal(query.env.GOCACHE, objects);
            assert.match(query.env.GOCACHEPROG!, /-receipt-name/);
            if (fail) return { status: 1, stderr: "compile failed" };
          }
        }
        return answer(query);
      };
      const build = () => fixture.build({ env, cacheDir: undefined });
      if (fail) assert.throws(build, /compile failed/);
      else build();
      assert.deepEqual(
        survived,
        ["-root", "build"],
        "artifact removed during a build",
      );
      assert.equal(fs.existsSync(artifacts), false);
      assert.deepEqual(fs.readdirSync(objects), []);
      assert.deepEqual(
        fs.readdirSync(path.join(leases, ".ttsc-build-leases")),
        [],
      );
    }
  }

  for (const mode of ["disabled", "caller", "explicit", "overlap"]) {
    const fixture = new SourceBuildFixture();
    const { root } = fixture;
    fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "");
    const cacheDir = mode === "explicit" ? fixture.cacheDir : undefined;
    const cache = cacheDir ?? path.join(root, "node_modules", ".cache", "ttsc");
    const artifacts = path.join(cache, "package-artifacts");
    const objects = path.join(mode === "overlap" ? artifacts : root, "objects");
    fs.mkdirSync(objects, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...prepareSourcePackage(fixture),
      GOCACHE: objects,
    };
    if (mode === "disabled") env.TTSC_PACKAGE_ARTIFACTS = "0";
    if (mode === "caller") env.GOCACHEPROG = "custom";
    const answer = fixture.go.reply;
    fixture.go.reply = (query) => {
      if (query.args[0] === "build" && fs.existsSync(artifacts))
        fs.writeFileSync(path.join(artifacts, ".last-used"), "0");
      return answer(query);
    };
    fixture.build({ env, cacheDir });
    assert.deepEqual(fs.readdirSync(objects), [], mode);
    if (mode !== "overlap")
      assert.equal(fs.existsSync(path.join(cache, "go-build")), false, mode);
  }
}
