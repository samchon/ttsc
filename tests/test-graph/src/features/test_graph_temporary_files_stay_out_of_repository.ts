import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { publishArtifactsResident } from "../../../../packages/graph/src/model/publishedArtifacts";
import { captureProcessOutput } from "../../../../packages/graph/src/nativeExecutable";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a TEMP inside the user's repository receives neither the dump output
 * capture nor the published artifact file, because files there would appear as
 * untracked changes.
 *
 * 1. Build a repository with `.git`, a project in `packages/app` and a `tmp`
 *    directory beside it.
 * 2. While TEMP, TMP and TMPDIR name that `tmp`, open and dispose an output
 *    capture for the project, then publish one artifact through stub discovery
 *    and sidecar ports.
 * 3. Assert `tmp` stayed empty while the capture was live and afterward, and the
 *    artifact file lies outside the repository.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the source capture and resident publication owners, listing the repository temp directory while the capture is live and reading the returned artifact path.
 * @evidence contracts/testing.md#independent-expectations The authored repository layout defines the directory that must stay empty and the tree the artifact file must lie outside, independent of the selector.
 * @evidence contracts/testing.md#distinguishing-cases The capture is observed while live as well as after disposal, and a positive publication forces an artifact file to be written rather than an empty answer.
 * @evidence contracts/testing.md#execution-ownership The source owners run in process with stub discovery and sidecar ports, so nothing is started. The test restores the three variables and removes the artifact file and the repository.
 */
export async function test_graph_temporary_files_stay_out_of_repository(): Promise<void> {
  const repository = fs.realpathSync.native(
    TestProject.tmpdir("graph-temporary-repository-"),
  );
  const project = path.join(repository, "packages", "app");
  const temp = path.join(repository, "tmp");
  fs.mkdirSync(path.join(repository, ".git"));
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(temp);

  const names = ["TEMP", "TMP", "TMPDIR"] as const;
  const before = names.map((name) => process.env[name]);
  let file: string | null = null;
  try {
    for (const name of names) process.env[name] = temp;

    const capture = captureProcessOutput(project);
    try {
      assert.deepEqual(fs.readdirSync(temp), []);
    } finally {
      capture.dispose();
    }

    const published = await publishArtifactsResident(
      {
        cwd: project,
        tsconfig: "tsconfig.json",
        runExternalCode: false,
        environment: {},
      },
      () => undefined,
      {
        resolve: async () => ({
          status: "resolved",
          plugins: [{ binary: "publisher", manifest: "manifest" }],
          isCurrent: async () => true,
          release: async () => {},
        }),
        runCommand: async (_command, args) => ({
          pid: 1,
          output: [],
          stdout:
            args[0] === "project-inputs"
              ? "{}"
              : JSON.stringify([
                  {
                    id: "a.md",
                    kind: "markdown_document",
                    name: "a",
                    file: "a.md",
                    external: false,
                    evidence: { startLine: 1 },
                  },
                ]),
          stderr: "",
          status: 0,
          signal: null,
        }),
      },
    );
    file = published.file;
    await published.discovery.release();

    assert.deepEqual(fs.readdirSync(temp), []);
    assert.ok(file);
    const relative = path.relative(repository, file);
    assert.ok(
      path.isAbsolute(relative) ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`),
      file,
    );
    assert.ok(path.basename(file).startsWith("ttsc-graph-artifacts-"), file);
  } finally {
    names.forEach((name, index) => {
      const value = before[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    if (file !== null) fs.rmSync(file, { force: true });
    fs.rmSync(repository, { recursive: true, force: true });
  }
}
