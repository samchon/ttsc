import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const {
  NEXT_VERSION_PATTERN,
  assertWorkspaceVersions,
  classifyReleaseTag,
  collectWorkspaceManifests,
  resolvePnpmCommand,
} = require("../../../../../config/release-version.cjs") as {
  NEXT_VERSION_PATTERN: RegExp;
  classifyReleaseTag: (
    tag: string | undefined,
    ref?: string,
  ) => { channel: "latest" | "next"; version: string };
  collectWorkspaceManifests: (root: string) => string[];
  assertWorkspaceVersions: (root: string, version: string) => string[];
  resolvePnpmCommand: (
    env?: NodeJS.ProcessEnv,
    execPath?: string,
    hint?: string,
  ) => { command: string; prefixArgs: string[] };
};

/**
 * Verifies the shared release-version helper validates tags, workspace
 * manifests and pnpm launcher resolution consistently across release and build
 * scripts.
 *
 * 1. Classify stable and next tags and reject malformed tags or mismatched git
 *    refs.
 * 2. Discover and validate workspace manifests in a synthetic checkout, failing
 *    loudly when any manifest drifts.
 * 3. Resolve both JS-script and native-binary `npm_execpath` values and reject
 *    missing `npm_execpath`.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the shared module directly on authored tags, synthetic workspace trees and environment maps.
 * @evidence contracts/testing.md#independent-expectations Expected channels, semver versions, manifest lists and launcher commands are stated directly.
 * @evidence contracts/testing.md#distinguishing-cases Stable vs next vs invalid tags, matching vs mismatched git refs, aligned vs drifted manifests, and JS vs binary pnpm launchers produce distinct outcomes.
 * @evidence contracts/testing.md#execution-ownership In-process unit test using TestProject temporary directories.
 */
export function test_release_version_validates_tags_manifests_and_pnpm(): void {
  // 1. Tag classification & next-version pattern
  assert.deepEqual(classifyReleaseTag("v1.2.3", "refs/tags/v1.2.3"), {
    channel: "latest",
    version: "1.2.3",
  });
  assert.deepEqual(
    classifyReleaseTag("v1.2.3-next.0", "refs/tags/v1.2.3-next.0"),
    {
      channel: "next",
      version: "1.2.3-next.0",
    },
  );
  assert.equal(NEXT_VERSION_PATTERN.test("0.41.2-next.1"), true);
  assert.equal(NEXT_VERSION_PATTERN.test("0.41.2"), false);
  assert.equal(NEXT_VERSION_PATTERN.test("v0.41.2-next.1"), false);
  assert.equal(NEXT_VERSION_PATTERN.test("0.41.2-next.01"), false);
  assert.throws(
    () => classifyReleaseTag("v1.2.3", "refs/heads/master"),
    /Unsupported release tag: v1\.2\.3/,
  );
  assert.throws(
    () => classifyReleaseTag("v01.2.3", "refs/tags/v01.2.3"),
    /Unsupported release tag/,
  );
  assert.throws(
    () => classifyReleaseTag(undefined, undefined),
    /Unsupported release tag/,
  );

  // 2. Workspace manifest discovery & version validation
  const root = TestProject.tmpdir("ttsc-release-version-");
  const version = "2.5.0-next.3";
  const manifestJson = `${JSON.stringify({ version })}\n`;
  TestProject.writeFiles(root, {
    "package.json": manifestJson,
    "config/package.json": manifestJson,
    "website/package.json": manifestJson,
    "benchmarks/performance/package.json": manifestJson,
    "packages/ttsc/package.json": manifestJson,
    "packages/banner/package.json": manifestJson,
    "packages/lint/test/lint-contributor-demo/package.json": manifestJson,
    "tests/test-ttsc/package.json": manifestJson,
    "packages/not-a-package/README.md": "ignored\n",
  });
  const manifests = collectWorkspaceManifests(root);
  assert.deepEqual(manifests, [
    "package.json",
    "config/package.json",
    "website/package.json",
    "benchmarks/performance/package.json",
    "packages/banner/package.json",
    "packages/ttsc/package.json",
    "tests/test-ttsc/package.json",
    "packages/lint/test/lint-contributor-demo/package.json",
  ]);
  assert.deepEqual(assertWorkspaceVersions(root, version), manifests);

  TestProject.writeFiles(root, {
    "packages/banner/package.json": `${JSON.stringify({ version: "2.4.9" })}\n`,
  });
  assert.throws(
    () => assertWorkspaceVersions(root, version),
    /packages\/banner\/package\.json: expected 2\.5\.0-next\.3, got 2\.4\.9/,
  );

  // 3. pnpm command resolution
  const nodePath = path.join("opt", "node", "bin", "node");
  assert.deepEqual(
    resolvePnpmCommand({ npm_execpath: "/corepack/pnpm.cjs" }, nodePath),
    { command: nodePath, prefixArgs: ["/corepack/pnpm.cjs"] },
  );
  assert.deepEqual(
    resolvePnpmCommand({ npm_execpath: "/usr/local/bin/pnpm" }, nodePath),
    { command: "/usr/local/bin/pnpm", prefixArgs: [] },
  );
  assert.throws(
    () => resolvePnpmCommand({}, nodePath, "Run via pnpm."),
    /Run via pnpm\./,
  );
}
