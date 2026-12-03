import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { EvidenceProcessOwnership } from "../../../utils/src/evidence/EvidenceProcessOwnership";
import { case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session } from "../features/evidence/scenes/case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session";
import { FixtureFiles } from "../internal/FixtureFiles";
import { Scenarios } from "../internal/Scenarios";
import { TransitionProject } from "../internal/evidence/internal/TransitionProject";
import {
  FIRST_BUILD_TIMEOUT,
  type ITtscEvidenceProject,
  type IWatchSession,
  assertExcludes,
  assertIncludes,
  assertStatus,
  startWatch,
} from "../internal/evidence/internal/index";
import {
  startSwaggerServer,
  stopSwaggerServer,
} from "../internal/evidence/internal/swaggerServer";

/**
 * Verifies one linked Evidence consumer carries findings and edits through its
 * real watch and graph connections.
 *
 * 1. Check a complete graph with local Markdown, ancestor files and HTTP.
 * 2. Edit those inputs through the watcher and verify warning, failure and repair.
 * 3. Change a heading in a resident graph session and verify its published name.
 *
 * @evidence contracts/testing.md#behavioral-verification Reaches the real typed configuration, linked contributor, check watcher and resident Graph producer. Authored edits must change watch status and diagnostics; the resident Graph scene requires the edited heading at the original address.
 * @evidence contracts/testing.md#independent-expectations The authored headings, route names, intended exit status and exact HTTP query supply the oracles. Native PID and load telemetry reports successful Program loads, not all Program objects or constructors.
 * @evidence contracts/testing.md#distinguishing-cases Complete graphs stay clear, a warning preserves status 0 and an invalidated ancestor reference yields status 2. Local Markdown edits preserve the host and load count. Physically external Markdown and Swagger each expose stale targets and clear after repair. The Graph scene preserves the anchor and changes the readable name.
 * @evidence contracts/testing.md#execution-ownership The candidate Evidence verdict awaits this entry and its named watcher and resident Graph callbacks. The legacy Evidence entries still own other assertions during rehearsal.
 * @evidence contracts/e2e.md#necessary-boundary Source units own claim selection, diagnosis and projections. This case needs the actual typed contributor and child launcher to publish status, watch inputs beyond Program files, forward an exact-query HTTP request and carry changed artifact text into a live Graph response.
 * @evidence contracts/e2e.md#shared-execution A linked consumer and its validated package links and native cache are shared. One watcher serves all check mutations. The published Graph connection needs its own resident session.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Only the case's Markdown and Swagger bytes move in the watcher. Each later write follows a settled verdict. The watcher joins before the next scene resets authored files, the HTTP child joins before its requests are checked, and project cleanup rejects retained process ownership.
 * @evidence contracts/e2e.md#preserved-coverage The Evidence inventory in migration/1988-evidence.md records the direct and boundary owners. This candidate keeps a complete graph, warning/status, stale findings, external reference refresh, and the existing joined resident artifact transition. Legacy consumers still run during rehearsal.
 */
export async function test_e2e_evidence_boundary(
  preparation: Parameters<typeof TransitionProject.open>[0] = {},
): Promise<void> {
  const project = await Scenarios.invoke(
    "Evidence boundary",
    "prepare-linked-consumer",
    TransitionProject.open,
    preparation,
  );
  await Scenarios.collect("Evidence boundary", [
    ["watch", () => watch(project)],
    [
      "resident-document",
      () =>
        case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session(
          project,
        ),
    ],
    ["release", project.cleanup],
  ]);
}

async function watch(project: ITtscEvidenceProject): Promise<void> {
  const server = await startSwaggerServer();
  let watcher: IWatchSession | undefined;
  await Scenarios.collect("Evidence watch boundary", [
    [
      "edits",
      async () => {
        const { "lint.config.ts": config, ...files } = FixtureFiles.read(
          "evidence/compact-boundary/project",
        );
        const workspaceFiles = FixtureFiles.read(
          "evidence/compact-boundary/workspace",
        );
        TransitionProject.enter(project, {
          compilerOptions: { exactOptionalPropertyTypes: true },
          lintConfig: config!.replace(
            "__REMOTE_SWAGGER_URL__",
            JSON.stringify(server.url),
          ),
          files,
          workspaceFiles,
        });
        const session = startWatch(project.directory, { diagnostics: true });
        watcher = session;
        const observe = async (timeout?: number) => {
          const first = await session.nextBuild(timeout);
          const last = (await session.settle()).at(-1) ?? first;
          return { ...last, output: stripVTControlCharacters(last.output) };
        };
        const baseline = await observe(FIRST_BUILD_TIMEOUT);
        assertStatus(baseline, 0, "The fully cited graph must pass.");
        assertExcludes(
          baseline,
          "[evidence/graph]",
          "The complete graph must stay silent.",
        );
        const telemetry =
          /@ttsc\/lint resident check: pid=\d+ programLoads=\d+/;
        const baselineLoad = baseline.output.match(telemetry)?.[0];
        assert.ok(
          baselineLoad,
          "The initial watch build must report the native host load.",
        );

        const write = (
          directory: string,
          file: string,
          bytes: string,
        ): void => {
          EvidenceProcessOwnership.assertAvailable(project.directory);
          fs.writeFileSync(path.join(directory, file), bytes, "utf8");
        };
        const document = "docs/review.md";
        write(
          project.directory,
          document,
          files[document]! + "\n## Second review {#new-review}\n",
        );
        const warning = await observe();
        assertStatus(
          warning,
          0,
          "Warning inheritance must preserve successful status.",
        );
        assertIncludes(
          warning,
          "warning TS",
          "The launcher must report the finding as a warning.",
        );
        assertIncludes(
          warning,
          "Missing acknowledgement for 'docs/review.md#new-review'",
          "The watcher must publish the new Markdown obligation.",
        );
        assert.equal(
          warning.output.match(telemetry)?.[0],
          baselineLoad,
          warning.output,
        );

        write(project.directory, document, files[document]!);
        const repaired = await observe();
        assertStatus(repaired, 0, "Restoring Markdown must restore the graph.");
        assertExcludes(
          repaired,
          "[evidence/graph]",
          "The withdrawn Markdown requirement must stop reporting.",
        );
        assert.equal(
          repaired.output.match(telemetry)?.[0],
          baselineLoad,
          repaired.output,
        );

        const checkAncestor = (file: string): void => {
          const relative = path.relative(
            fs.realpathSync.native(project.directory),
            fs.realpathSync.native(path.join(project.workspace, file)),
          );
          assert.ok(
            relative.startsWith(".." + path.sep),
            `${file} must be physically outside the compiler project.`,
          );
        };
        const ancestor = "api/docs/contract.md";
        checkAncestor(ancestor);
        write(project.workspace, ancestor, "## Renamed {#renamed}\n");
        const staleDocument = await observe();
        assertStatus(
          staleDocument,
          2,
          "An edited ancestor Markdown glob must fail the check.",
        );
        assertIncludes(
          staleDocument,
          "Unresolved evidence target 'docs/contract.md#contract'",
          "The watcher must withdraw the previous heading.",
        );
        write(project.workspace, ancestor, workspaceFiles[ancestor]!);
        const restoredDocument = await observe();
        assertStatus(
          restoredDocument,
          0,
          "Restoring ancestor Markdown must recover.",
        );
        assertExcludes(
          restoredDocument,
          "[evidence/graph]",
          "Restored Markdown must leave no finding.",
        );

        const swagger = "api/openapi.json";
        checkAncestor(swagger);
        write(
          project.workspace,
          swagger,
          workspaceFiles[swagger]!.replace('"/local"', '"/renamed"'),
        );
        const invalidated = await observe();
        assertStatus(
          invalidated,
          2,
          "A renamed ancestor operation must fail the check.",
        );
        assertIncludes(
          invalidated,
          "error TS",
          "The CLI must render the error severity.",
        );
        assertIncludes(
          invalidated,
          "Missing acknowledgement for 'GET:/renamed'",
          "The new route must be a current requirement.",
        );
        assertIncludes(
          invalidated,
          "Unresolved evidence target 'GET:/local'",
          "The original operation must become stale.",
        );

        write(project.workspace, swagger, workspaceFiles[swagger]!);
        const restored = await observe();
        assertStatus(
          restored,
          0,
          "Restoring the ancestor document must repair the check.",
        );
        assertExcludes(
          restored,
          "[evidence/graph]",
          "Restored operations must leave no finding.",
        );
      },
    ],
    ["close-watcher", () => watcher?.close()],
    ["close-http", () => stopSwaggerServer(server.child)],
    [
      "exact-http-request",
      () => {
        assert.ok(
          server.requests.length > 0,
          "Evidence must issue a real Swagger HTTP request.",
        );
        for (const request of server.requests)
          assert.equal(request, "/openapi.json?revision=1");
      },
    ],
  ]);
}
