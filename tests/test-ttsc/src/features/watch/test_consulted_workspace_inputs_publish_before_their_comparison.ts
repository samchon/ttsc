import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { publishConsultedWorkspaceInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/publishConsultedWorkspaceInputs";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch publishes what workspace ownership consulted before it
 * compares the newly watched paths with what the check read.
 *
 * A check reads the workspace manifest before the watch observes it, so an edit
 * in between reaches no watcher; only a comparison after registration finds it
 * (samchon/ttsc#1994).
 *
 * 1. Publish a first manifest digest and require no cycle request.
 * 2. Publish the same paths again and require no publication.
 * 3. Add a config edited during publication and require a request after it.
 * 4. Drop a path, change an already watched one, and fail a publication.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production step with a recording publication over real files and compares the published lists, the returned list and the order of publication and cycle request.
 * @evidence contracts/testing.md#independent-expectations Digests come from node:crypto over the authored bytes and kinds from what the test created, so each expected request follows from the authored edit.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged set publishes nothing; an added unchanged path publishes without a request; an added path edited during publication requests after it; a dropped path and an edited path watched before the check publish without a request; a failed publication requests nothing.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export over a TestProject allocation; no watcher or host starts.
 */
export async function test_consulted_workspace_inputs_publish_before_their_comparison(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-publication-"),
  );
  const manifest = path.join(root, "pnpm-workspace.yaml");
  const config = path.join(root, "tsconfig.json");
  fs.writeFileSync(manifest, 'packages: ["a/*"]\n');
  fs.writeFileSync(config, "{}");
  const digest = (text: string) =>
    "sha256:" + crypto.createHash("sha256").update(text).digest("hex");
  const events: string[] = [];
  const publish =
    (edit?: () => void) =>
    async (files: readonly string[]): Promise<void> => {
      events.push(`publish:${files.map((file) => path.basename(file))}`);
      edit?.();
    };
  const onStale = () => events.push("stale");

  let watched = await publishConsultedWorkspaceInputs(
    [],
    { [manifest]: digest('packages: ["a/*"]\n') },
    publish(),
    onStale,
  );
  assert.deepEqual(watched, [manifest]);
  assert.deepEqual(events.splice(0), ["publish:pnpm-workspace.yaml"]);

  assert.equal(
    await publishConsultedWorkspaceInputs(
      watched,
      { [manifest]: "sha256:stale-but-already-watched" },
      publish(),
      onStale,
    ),
    watched,
    "an unchanged path set keeps the watched list",
  );
  assert.deepEqual(events.splice(0), [], "and neither publishes nor compares");

  watched = await publishConsultedWorkspaceInputs(
    watched,
    { [config]: "file", [manifest]: digest('packages: ["a/*"]\n') },
    publish(() => {
      fs.rmSync(config);
      fs.mkdirSync(config);
    }),
    onStale,
  );
  assert.deepEqual(watched, [manifest, config].sort());
  assert.deepEqual(
    events.splice(0),
    ["publish:pnpm-workspace.yaml,tsconfig.json", "stale"],
    "an added path edited before registration requests a cycle afterwards",
  );

  fs.writeFileSync(manifest, 'packages: ["b/*"]\n');
  watched = await publishConsultedWorkspaceInputs(
    watched,
    { [manifest]: digest('packages: ["a/*"]\n') },
    publish(),
    onStale,
  );
  assert.deepEqual(watched, [manifest]);
  assert.deepEqual(
    events.splice(0),
    ["publish:pnpm-workspace.yaml"],
    "a path watched before the check reports its own change",
  );

  await assert.rejects(
    publishConsultedWorkspaceInputs(
      watched,
      { [config]: "file", [manifest]: digest('packages: ["b/*"]\n') },
      async () => {
        throw new Error("registration refused");
      },
      onStale,
    ),
    /registration refused/,
  );
  assert.deepEqual(
    events.splice(0),
    [],
    "a failed publication requests nothing",
  );

  assert.deepEqual(
    await publishConsultedWorkspaceInputs(
      watched,
      undefined,
      publish(),
      onStale,
    ),
    [],
  );
  assert.deepEqual(
    events.splice(0),
    ["publish:"],
    "an empty report unwatches the paths",
  );
}
