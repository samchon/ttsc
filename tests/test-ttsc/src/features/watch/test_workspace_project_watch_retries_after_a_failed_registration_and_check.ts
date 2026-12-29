import assert from "node:assert/strict";
import path from "node:path";

import { WorkspaceProjectWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a thrown delegated check cannot consume a refused watch's retry. A
 * project without a watch may never hear the edit that repairs the check.
 *
 * 1. Refuse creation or the first refresh, then throw while opening or running the
 *    session. Require both errors and one recovery request.
 * 2. Fail again. Only an attached watch should receive a failed report.
 * 3. Deliver a sibling edit and require a full reload. Separately, close during
 *    the failed check and require no further requests.
 *
 * @evidence contracts/testing.md#behavioral-verification The workspace owner runs the real delegated queue and settlement. The test counts change requests and checks the delivered errors, refresh modes, reloads and session releases.
 * @evidence contracts/testing.md#independent-expectations A missing watcher needs one automatic recovery opportunity. A second failure must wait for an independent event. Only an attached watcher can consume a failed report.
 * @evidence contracts/testing.md#distinguishing-cases Failed creation leaves no watch. A refused listing leaves one that must learn about both thrown checks. Session creation can fail before a run. Closing during the run cancels recovery. The registration order test covers returned checks.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner discovers this export under watch. The session and topology use in-process operations with no worker or native compiler.
 */
export async function test_workspace_project_watch_retries_after_a_failed_registration_and_check(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": "{}",
      "broken/tsconfig.json": "{}",
      "sibling/tsconfig.json": "{}",
    }),
  );
  const consumer = path.join(root, "tsconfig.json");
  const broken = path.join(root, "broken", "tsconfig.json");
  const sibling = path.join(root, "sibling", "tsconfig.json");
  for (const refusal of ["creation", "listing"]) {
    for (const failure of ["run", "session", "close"]) {
      let attempts = 0;
      let requests = 0;
      let sessions = 0;
      let releases = 0;
      let editSibling = (): void => assert.fail("sibling has no watch");
      const errors: unknown[] = [];
      const reports: string[] = [];
      const changes: unknown[] = [];
      const refused = new Error(refusal);
      const watch: WorkspaceProjectWatch = new WorkspaceProjectWatch(
        {},
        {
          onChange: () => ++requests,
          onError: (_, error) => errors.push(error),
          onFailure: (error) => {
            throw error;
          },
        },
        {
          check: () => assert.fail("unexpected synchronous check"),
          checkAsync: async () => assert.fail("unexpected one-shot check"),
          createSession: () => {
            if (failure === "session" && attempts === 0) {
              ++attempts;
              throw new Error("session failed");
            }
            ++sessions;
            return {
              close: async () => {
                ++releases;
              },
              run: async (options, change) => {
                if (options.tsconfig === broken) {
                  changes.push(change);
                  if (failure === "close") await watch.close();
                  if (++attempts <= 2) throw new Error("run failed");
                }
                return { diagnostics: [], status: 0, stderr: "", stdout: "" };
              },
            };
          },
          createTopology: (options, callbacks) => {
            const target = options.tsconfig === broken;
            if (target && refusal === "creation" && attempts < 2) throw refused;
            if (!target) editSibling = () => callbacks.onTopologyChange();
            return {
              beginBuild: () => 0,
              close: async () => {},
              endBuild: () => {},
              flushNotifications: async () => {},
              followUnresolvedImports: async () => {},
              membershipRevision: 0,
              refresh: async (notify, _files, _revision, mode) => {
                if (!target) return;
                if (!notify && refusal === "listing") throw refused;
                if (notify) reports.push(mode ?? "report");
              },
              setDescriptorInputs: async () => {},
              setExtraInputs: async () => {},
              setProjectInputs: async () => {},
              whenIdle: async () => {},
            };
          },
        },
      );
      const cycle = async () => {
        const result = await watch.checksAsync()(consumer, [broken, sibling]);
        await watch.settle();
        return result;
      };
      try {
        const first = await cycle();
        assert.deepEqual(errors, [refused]);
        if (failure === "close") {
          assert.equal(first.stderr, "");
          assert.equal(requests, 0);
          assert.deepEqual(reports, []);
          assert.equal(sessions, 1);
          continue;
        }
        assert.equal(first.status, 2);
        assert.equal(first.stderr, `ttsc: ${broken}: ${failure} failed\n`);
        assert.equal(requests, 1, "a thrown check lost the registration retry");
        const second = await cycle();
        assert.equal(second.status, 2);
        assert.equal(second.stderr, `ttsc: ${broken}: run failed\n`);
        assert.equal(requests, 1, "repeated failures scheduled another cycle");
        assert.deepEqual(changes.at(-1), { reload: true });
        const attached = refusal === "listing";
        assert.deepEqual(errors, attached ? [refused] : [refused, refused]);
        assert.deepEqual(
          reports,
          attached ? ["reportFailed", "reportFailed"] : [],
        );

        editSibling();
        assert.equal(requests, 2);
        const recovered = await cycle();
        assert.equal(recovered.status, 0);
        assert.equal(recovered.stderr, "");
        assert.equal(attempts, 3);
        assert.deepEqual(changes.at(-1), { reload: true });
        assert.equal(reports.at(-1), "report");
        assert.equal(requests, 2);
      } finally {
        await watch.close();
        assert.equal(releases, sessions);
      }
    }
  }
}
