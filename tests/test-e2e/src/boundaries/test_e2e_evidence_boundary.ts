import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { case_evidence_file_links_resolve_from_markdown_and_typescript } from "../features/evidence/scenes/case_evidence_file_links_resolve_from_markdown_and_typescript";
import { case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session } from "../features/evidence/scenes/case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session";
import { case_evidence_graph_severity_controls_exit_status } from "../features/evidence/scenes/case_evidence_graph_severity_controls_exit_status";
import { FixtureFiles } from "../internal/FixtureFiles";
import { Scenarios } from "../internal/Scenarios";
import { EvidenceConsumerCorpus } from "../internal/evidence/internal/EvidenceConsumerCorpus";
import { PositiveWatchBatch } from "../internal/evidence/internal/PositiveWatchBatch";
import { TransitionProject } from "../internal/evidence/internal/TransitionProject";
import {
  type ITtscEvidenceProject,
  assertExcludes,
  assertIncludes,
  assertStatus,
  resolveDependency,
  runCheck,
} from "../internal/evidence/internal/index";
import type { positiveWatchCases } from "../internal/evidence/internal/positiveWatchCases";
import {
  startSwaggerServer,
  stopSwaggerServer,
} from "../internal/evidence/internal/swaggerServer";

/**
 * Verifies one linked Evidence consumer carries findings and edits through its
 * real check, watch and Graph connections.
 *
 * 1. Check severity, scoped source membership and the authored compiler options.
 * 2. Publish a changed heading through a resident Graph session.
 * 3. Drive watch admission, reload, parser-cache and ancestor input changes.
 *
 * @evidence contracts/testing.md#behavioral-verification Real CLI checks distinguish severity and verify file links, citation-only imports, JSX options, default config membership and declaration-file exclusion. The Graph scene checks the changed heading at its original address. One watcher reaches generated Swagger, empty Markdown, config and review transitions, same-directory cold parity, external sources, and private parser-cache controls.
 * @evidence contracts/testing.md#independent-expectations Authored headings, operation names, literal statuses and exact HTTP query provide independent inputs. Native PID and load telemetry identify the resident host and successful Program loads.
 * @evidence contracts/testing.md#distinguishing-cases The staged and documented config callbacks exercise different reload causes. First admission and deletion differ from changed known inputs. Private loader revocation separates unchanged hits from the two changed-byte misses in the same native process. The one-shot severity scene retains its independent exit status oracle.
 * @evidence contracts/testing.md#execution-ownership The candidate evidence.consumer receipt awaits the selected named operations. The legacy Evidence entries keep their separate declarations during rehearsal. The linked compiler manifest emitted by this entry identifies its workspace target.
 * @evidence contracts/e2e.md#necessary-boundary Source owners cover claim and loader semantics. Real checks observe exit status, typed configuration transport, filesystem events beyond Program files, exact HTTP fetching and a changed Graph artifact in the joined consumer.
 * @evidence contracts/e2e.md#shared-execution One linked installation, native producer and cache serve check, resident Graph and watch. One watched Alpha configuration combines local, ancestor and HTTP inputs with the warm/cold comparison. The other watch configurations preserve distinct startup and invalidation inputs.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each real check returns before the next scene resets authored inputs. The Graph session joins before watch starts. The watcher detaches its private loader copy and revokes it last. HTTP and native closure are checked before releasing their inputs.
 * @evidence contracts/e2e.md#preserved-coverage The Evidence inventory maps each retained callback and direct unit. The combined watcher keeps warning status, native identity, reload ordering, both external channels and the original non-overlapping live controls.
 */
export async function test_e2e_evidence_boundary(
  preparation: { workspaceParent?: string } = {},
): Promise<void> {
  const started = performance.now();
  const project = await Scenarios.invoke(
    "Evidence boundary",
    "prepare-linked-consumer",
    TransitionProject.open,
    preparation,
  );
  await Scenarios.collect("Evidence boundary", [
    [
      "linked-compiler-identity",
      () => {
        const fromProject = createRequire(
          path.join(project.directory, "package.json"),
        );
        const compiler = fromProject("typescript/package.json") as {
          version: string;
          gitHead?: string;
        };
        const sdkManifest = fromProject.resolve("ttsc/package.json");
        const sdk = fromProject(sdkManifest) as { version: string };
        assert.equal(
          path.dirname(fs.realpathSync.native(sdkManifest)),
          fs.realpathSync.native(resolveDependency("ttsc")),
          "The linked compiler and spawned launcher must share the SDK.",
        );
        console.info(
          "TTSC_EVIDENCE_LINKED_COMPILER " +
            JSON.stringify({
              version: compiler.version,
              gitHead: compiler.gitHead ?? null,
              sdkVersion: sdk.version,
              setupMilliseconds: performance.now() - started,
            }),
        );
      },
    ],
    [
      "one-shot-severity",
      () => case_evidence_graph_severity_controls_exit_status(project),
    ],
    [
      "file-link-transitions",
      () =>
        case_evidence_file_links_resolve_from_markdown_and_typescript(project),
    ],
    ["compiler-option-profiles", () => compilerProfiles(project)],
    [
      "resident-document",
      () =>
        case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session(
          project,
        ),
    ],
    ["watch", () => watch(project)],
    ["release", project.cleanup],
  ]);
}

async function compilerProfiles(project: ITtscEvidenceProject): Promise<void> {
  const profiles = [
    { name: "composed-graph", compilerOptions: { jsx: "preserve" } },
    {
      name: "readme-cite",
      compilerOptions: { noUnusedLocals: true },
      include: ["src"],
    },
    { name: "readme-configure", include: ["src"] },
    { name: "singular-config-included" },
    { name: "singular-declarations", include: ["src"] },
  ];
  await Scenarios.collect(
    "Evidence compiler profiles",
    profiles.map(({ name, compilerOptions, include }) => [
      name,
      () => {
        const prefix = `evidence/${name}`;
        TransitionProject.enter(project, {
          compilerOptions,
          include,
          lintConfig: EvidenceConsumerCorpus.read(`${prefix}/configuration`)[
            "lint.config.ts"
          ]!,
          files: EvidenceConsumerCorpus.read(`${prefix}/project`),
        });
        const result = runCheck(project.directory);
        if (name === "singular-config-included") {
          assertStatus(result, 2, "The included anonymous config must fail.");
          assertIncludes(
            result,
            "An anonymous default export has no name",
            "The finding must identify the anonymous default.",
          );
        } else {
          assertStatus(result, 0, "The authored compiler profile must pass.");
          if (name === "composed-graph")
            assertExcludes(
              result,
              "Missing acknowledgement",
              "The graph is complete.",
            );
          if (name === "singular-declarations")
            assertExcludes(
              result,
              "evidence/singular",
              "Declarations are outside this rule.",
            );
        }
      },
    ]),
  );
}

async function watch(project: ITtscEvidenceProject): Promise<void> {
  const server = await startSwaggerServer();
  await Scenarios.collect("Evidence watch boundary", [
    [
      "shared-watcher",
      () => {
        const { "lint.config.ts": config, ...files } = FixtureFiles.read(
          "evidence/compact-boundary/project",
        );
        const workspaceFiles = FixtureFiles.read(
          "evidence/compact-boundary/workspace",
        );
        return PositiveWatchBatch.run(
          {},
          {
            project,
            alpha: {
              lintConfig: config!.replace(
                "__REMOTE_SWAGGER_URL__",
                JSON.stringify(server.url),
              ),
              files,
              workspaceFiles,
            },
            examine: function linkedInputsPhase(context) {
              return linkedInputs(context, files, workspaceFiles);
            },
          },
        );
      },
    ],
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

async function linkedInputs(
  context: positiveWatchCases.Context,
  files: Readonly<Record<string, string>>,
  workspaceFiles: Readonly<Record<string, string>>,
): Promise<void> {
  const observe = async (status: number) => {
    const actual = await context.next(status);
    return { ...actual, output: stripVTControlCharacters(actual.output) };
  };
  const { baseline, check, write } = context;
  check(() =>
    assertExcludes(
      baseline,
      "[evidence/graph]",
      "Complete graphs stay silent.",
    ),
  );
  const telemetry = /@ttsc\/lint resident check: pid=\d+ programLoads=\d+/;
  const baselineLoad = baseline.output.match(telemetry)?.[0];
  assert.ok(baselineLoad, "The watcher must report its initial host load.");

  const document = "docs/review.md";
  write(document, files[document]! + "\n## Second review {#new-review}\n");
  const warning = await observe(0);
  check(() => assertStatus(warning, 0, "Inherited warning must succeed."));
  check(() =>
    assertIncludes(warning, "warning TS", "Render the real warning."),
  );
  check(() =>
    assertIncludes(
      warning,
      "Missing acknowledgement for 'docs/review.md#new-review'",
      "Publish the new Markdown obligation.",
    ),
  );
  check(() => assert.equal(warning.output.match(telemetry)?.[0], baselineLoad));

  write(document, files[document]!);
  const repaired = await observe(0);
  check(() =>
    assertStatus(repaired, 0, "Restoring Markdown repairs the graph."),
  );
  check(() =>
    assertExcludes(
      repaired,
      "[evidence/graph]",
      "The obligation is withdrawn.",
    ),
  );
  check(() =>
    assert.equal(repaired.output.match(telemetry)?.[0], baselineLoad),
  );

  const edits = [
    {
      file: "api/docs/contract.md",
      bytes: "## Renamed {#renamed}\n",
      stale: "Unresolved evidence target 'docs/contract.md#contract'",
    },
    {
      file: "api/openapi.json",
      bytes: workspaceFiles["api/openapi.json"]!.replace(
        '"/local"',
        '"/renamed"',
      ),
      stale: "Unresolved evidence target 'GET:/local'",
      added: "Missing acknowledgement for 'GET:/renamed'",
    },
  ];
  for (const { file, bytes, stale, added } of edits) {
    const relative = path.relative(
      fs.realpathSync.native(context.localRoot),
      fs.realpathSync.native(path.join(context.outsideRoot, file)),
    );
    assert.ok(relative.startsWith(".." + path.sep), file);
    write(file, bytes, true);
    const changed = await observe(2);
    check(() => assertStatus(changed, 2, "An ancestor edit must fail."));
    check(() => assertIncludes(changed, stale, "Withdraw the prior target."));
    if (added !== undefined) {
      check(() =>
        assertIncludes(changed, "error TS", "Render the real error."),
      );
      check(() => assertIncludes(changed, added, "Publish the new operation."));
    }

    write(file, workspaceFiles[file]!, true);
    const restored = await observe(0);
    check(() =>
      assertStatus(restored, 0, "Restoring ancestor bytes recovers."),
    );
    check(() =>
      assertExcludes(
        restored,
        "[evidence/graph]",
        "Restored graphs stay clear.",
      ),
    );
  }
}
