import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { publishConsultedWorkspaceInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/publishConsultedWorkspaceInputs";
import { PnpmWorkspace } from "../../../../../packages/ttsc/src/internal/PnpmWorkspace";
import { LateLoads } from "../../../../../packages/ttsc/src/launcher/internal/watch/LateLoads";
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
 * 3. Change a config or add a package alias during publication, or let two readers
 *    see two states of an added path, and require a request after it.
 * 4. Check which pattern shapes supply a complete directory observation.
 * 5. Record an added path as moved in five checks in a row: three request a cycle.
 *    A difference after registration still does, and an unchanged set starts the
 *    count again (samchon/ttsc#3903).
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production step with a recording publication over real files and compares the published lists, the returned list and the order of publication and cycle request.
 * @evidence contracts/testing.md#independent-expectations Digests come from node:crypto over the authored bytes and kinds from what the test created, so each expected request follows from the authored edit.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged set publishes nothing. Added paths edited during publication require a request, unlike previously watched paths. A terminal alternation has a bounded listing. Recursive patterns and leading negated extglobs must not supply a partial candidate set. A path that the check recorded as moved stands against one that the comparison finds changed.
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
  const late = new LateLoads();

  let watched = await publishConsultedWorkspaceInputs(
    [],
    [{ [manifest]: digest('packages: ["a/*"]\n') }],
    late,
    publish(),
    onStale,
  );
  assert.deepEqual(watched, [manifest]);
  assert.deepEqual(events.splice(0), ["publish:pnpm-workspace.yaml"]);

  assert.equal(
    await publishConsultedWorkspaceInputs(
      watched,
      [
        { [manifest]: "sha256:stale-but-already-watched" },
        { [manifest]: "sha256:as-another-reader-saw-it" },
      ],
      late,
      publish(),
      onStale,
    ),
    watched,
    "an unchanged path set keeps the watched list",
  );
  assert.deepEqual(events.splice(0), [], "and neither publishes nor compares");

  watched = await publishConsultedWorkspaceInputs(
    watched,
    [{ [config]: "file" }, { [manifest]: digest('packages: ["a/*"]\n') }],
    late,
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
    [{ [manifest]: digest('packages: ["a/*"]\n') }],
    late,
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
      [{ [config]: "file", [manifest]: digest('packages: ["b/*"]\n') }],
      late,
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
      [],
      late,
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
  for (const former of ["b", "a"])
    await publishConsultedWorkspaceInputs(
      [],
      [
        { [manifest]: digest('packages: ["b/*"]\n') },
        { [manifest]: digest(`packages: ["${former}/*"]\n`) },
      ],
      late,
      publish(),
      onStale,
    );
  assert.deepEqual(
    events.splice(0),
    ["publish:pnpm-workspace.yaml", "publish:pnpm-workspace.yaml", "stale"],
    "an added path that two readers saw in two states requests a cycle",
  );
  const packages = path.join(root, "packages");
  fs.mkdirSync(packages);
  const alias = path.join(packages, "new");
  const empty = { [packages]: "entries:" + digest(packages + "\0").slice(7) };
  const proof = PnpmWorkspace.discoveryInputs(root, ["packages/@(new|old)"]);
  assert.equal(proof?.entries[packages], empty[packages]);
  assert.equal(PnpmWorkspace.discoveryInputs(root, ["packages/**"]), null);
  assert.equal(
    PnpmWorkspace.discoveryInputs(root, ["packages", "!(legacy)"]),
    null,
  );
  assert.deepEqual(
    Object.keys(PnpmWorkspace.discoveryInputs(root, [])!.entries),
    [],
  );
  await publishConsultedWorkspaceInputs([], [empty], late, publish(), onStale);
  assert.deepEqual(events.splice(0), ["publish:packages"]);
  fs.mkdirSync(alias);
  const ordinary = PnpmWorkspace.packageDirectoryObservation(packages);
  fs.rmdirSync(alias);
  try {
    await publishConsultedWorkspaceInputs(
      [],
      [empty],
      late,
      publish(() => fs.symlinkSync(config, alias, "junction")),
      onStale,
    );
    assert.deepEqual(events.splice(0), ["publish:packages", "stale"]);
    assert.notEqual(
      PnpmWorkspace.packageDirectoryObservation(packages),
      ordinary,
    );
  } finally {
    if (fs.existsSync(alias)) fs.unlinkSync(alias);
  }

  // 5.
  const text = 'packages: ["b/*"]\n';
  /** Consult one new path, and tell whether that requested a cycle. */
  const asks = async (
    consulted: Readonly<Record<string, string>>,
  ): Promise<boolean> => {
    await publishConsultedWorkspaceInputs(
      [],
      [consulted],
      late,
      publish(),
      onStale,
    );
    return events.splice(0).includes("stale");
  };
  const moved: Readonly<Record<string, string>> = { [manifest]: "moved" };
  const steady = { [manifest]: digest(text) };
  assert.equal(await asks(steady), false);
  const asked: boolean[] = [];
  for (let count = 1; count <= 5; ++count) asked.push(await asks(moved));
  assert.deepEqual(asked, [true, true, true, false, false]);
  assert.equal(
    await asks({ ...moved, [packages]: "missing" }),
    true,
    "a difference found by the comparison still requests a cycle",
  );
  assert.equal(await asks(moved), false, "which does not end the row");
  watched = await publishConsultedWorkspaceInputs(
    [manifest],
    [steady],
    late,
    publish(),
    onStale,
  );
  assert.deepEqual(watched, [manifest]);
  assert.equal(await asks(moved), true, "an unchanged set ends the row");
}
