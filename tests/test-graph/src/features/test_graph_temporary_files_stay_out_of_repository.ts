import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a TEMP inside the user's repository receives neither the dump output
 * capture nor the published artifact file, because files there would appear as
 * untracked changes.
 *
 * 1. Build a repository with `.git`, a project in `packages/app` and a `tmp`
 *    directory beside it.
 * 2. In a child whose TEMP, TMP and TMPDIR name that `tmp`, open and dispose an
 *    output capture for the project, then publish one artifact through stub
 *    discovery and sidecar ports.
 * 3. Assert `tmp` stayed empty while the capture was live and afterward, and the
 *    artifact file lies outside the repository.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the source capture and resident publication owners in a child with its environment as input, listing the repository temp directory while the capture is live and reading the returned artifact path.
 * @evidence contracts/testing.md#independent-expectations The authored repository layout defines the directory that must stay empty and the tree the artifact file must lie outside, independent of the selector.
 * @evidence contracts/testing.md#distinguishing-cases The capture is observed while live as well as after disposal, and a positive publication forces an artifact file to be written rather than an empty answer.
 * @evidence contracts/testing.md#execution-ownership One Node child runs the source owners with stub discovery and sidecar ports; no compiler or native graph process starts. The test removes the returned artifact file.
 */
export function test_graph_temporary_files_stay_out_of_repository(): void {
  const repository = fs.realpathSync.native(
    TestProject.tmpdir("graph-temporary-repository-"),
  );
  const project = path.join(repository, "packages", "app");
  const temp = path.join(repository, "tmp");
  fs.mkdirSync(path.join(repository, ".git"));
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(temp);

  const source = path.join(TestProject.WORKSPACE_ROOT, "packages", "graph");
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "config",
          "register-unit-loader.mjs",
        ),
      ).href,
      "-e",
      CHILD,
      path.join(source, "src", "nativeExecutable.ts"),
      path.join(source, "src", "model", "publishedArtifacts.ts"),
      project,
      temp,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
      windowsHide: true,
    },
  );
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout) as {
    live: string[];
    after: string[];
    file: string;
  };
  try {
    assert.deepEqual(result.live, []);
    assert.deepEqual(result.after, []);
    const relative = path.relative(repository, result.file);
    assert.ok(
      path.isAbsolute(relative) ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`),
      result.file,
    );
    assert.ok(
      path.basename(result.file).startsWith(`ttsc-graph-artifacts-`),
      result.file,
    );
  } finally {
    fs.rmSync(result.file, { force: true });
  }
}

const CHILD = `
const fs = require("node:fs");
const [nativeExecutable, publishedArtifacts, project, temp] = process.argv.slice(1);
(async () => {
  const capture = require(nativeExecutable).captureProcessOutput(project);
  const live = fs.readdirSync(temp);
  capture.dispose();
  const proof = {
    status: "resolved",
    plugins: [{ binary: "publisher", manifest: "manifest" }],
    isCurrent: async () => true,
    release: async () => {},
  };
  const nodes = [{ id: "a.md", kind: "markdown_document", name: "a", file: "a.md", external: false, evidence: { startLine: 1 } }];
  const published = await require(publishedArtifacts).publishArtifactsResident(
    { cwd: project, tsconfig: "tsconfig.json", runExternalCode: false, environment: {} },
    () => undefined,
    {
      resolve: async () => proof,
      runCommand: async (_command, args) => ({
        pid: 1,
        output: [],
        stdout: args[0] === "project-inputs" ? "{}" : JSON.stringify(nodes),
        stderr: "",
        status: 0,
        signal: null,
      }),
    },
  );
  await published.discovery.release();
  process.stdout.write(JSON.stringify({ live, after: fs.readdirSync(temp), file: published.file }));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
