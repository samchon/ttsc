import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { CaseReceipts } from "../../../utils/src/CaseReceipts";
import { GoBoundary } from "../internal/GoBoundary";
import { InstalledSdk } from "../internal/InstalledSdk";
import { installedSdkBoundaries } from "../internal/installedSdkBoundaries";
import { verifyInstalledPublisherRefusal } from "../internal/ttsc/verifyInstalledPublisherRefusal";
import { verifyInstalledCompilerOutputs } from "../internal/verifyInstalledCompilerOutputs";
import { BatchWorkspace } from "./BatchWorkspace";

const COMMON = [
  "packaging.install",
  "packaging.native-identity",
  "packaging.reject-candidate",
  "runtime.installed",
] as const;
const WATCH = [
  "watch-compiler-incremental-state",
  "watch-broker",
  "watch-compiler-topology",
  "watch-plugin-source",
  "watch-directory-alias",
] as const;
const INSTALLED = [
  "packaging.compiler-volume-case",
  "packaging.snapshot-merge",
  "packaging.path-identity",
  "packaging.directory-case",
  "packaging.lock-retirement",
  "packaging.resident-lifetime",
] as const;
const PLANS = {
  "win32-x64": [
    ...WATCH,
    ...INSTALLED,
    "compiler.lsp.transport",
    "packaging.windows-junction-go",
    "packaging.windows-runtime-junction",
    "packaging.windows-short-cwd",
    "packaging.windows-editor-install-shim",
    "packaging.windows-editor-server-shim",
    "metro.worker-session",
    "graph.transport",
    "graph.native-lifetimes",
    "evidence.consumer",
    "evidence.backend",
  ],
  "linux-arm64": [
    ...WATCH,
    ...INSTALLED,
    "watch-linux-helper",
    "watch-linux-tracker-roots",
    "watch-linux-shared-directories",
    "watch-startup-coalescing",
    "watch-worker-transport",
    "watch-resident-inputs",
  ],
  "darwin-arm64": [...WATCH, ...INSTALLED],
  "linux-x64-typescript-7.1": [
    "packaging.typescript-targets",
    "packaging.compiler-outputs",
    "packaging.graph-producers",
    "packaging.publisher-refusal-7.1",
    "compiler.lsp.transport",
    "native_sdk_delegation",
    "test_loadprojectplugins_cjs_descriptor_defers_runtime_build_modules",
    "test_loadprojectplugins_tracks_bun_esm_descriptor_dependencies",
    "test_plugin_descriptor_failures_propagate_and_cleanup_ttsx_temp",
    "test_ttsc_descriptor_input_report_preserves_order_and_failure",
    "test_plugin_corpus_source_plugin_warm_load_proves_inputs_without_go_selection",
    "test_buildsourceplugin_builds_against_the_compiler_source_a_project_declares",
    "test_source_package_artifact_publisher_seals_real_builder_actions",
    "test_gobuildcache_prunes_lru_objects_outside_active_build_leases",
    "test_buildsourceplugin_waiter_reuses_binary_published_during_release",
    "test_buildsourceplugin_waiter_recovers_when_holder_fails_and_releases",
    "graph.transport",
    "graph.mapper-permission",
    "graph.native-lifetimes",
    "evidence.consumer",
    "evidence.backend",
    "utility/lint-transport",
    "utility/linked-emit",
    "utility/banner-package",
    "utility/wasm-release",
    "unplugin.native-envelope",
    "unplugin.esbuild-context",
    "unplugin.webpack-rspack",
    "unplugin.rollup-cache",
    "unplugin.turbopack-worker",
    "unplugin.vite-serve",
    "unplugin.vite-optimizer",
    "unplugin.vite8-optimizer",
    "unplugin.bun-sessions",
    "unplugin.process-session",
  ],
} as const;
const EVIDENCE_SKIP =
  "typia backend activation requires the TypeScript 7.0 consumer";

/**
 * Verifies each selected real boundary settles under its required runtime.
 *
 * 1. Validate the actual runner and runtime before preparing the candidate.
 * 2. Install the SDK once, then invoke the selected package and host owners.
 * 3. Verify the actual receipts against the required matrix and release inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification The candidate entry checks exact Node, OS and architecture. It invokes the actual default SDK locators and package/CLI/host checks; each awaited return, failure or supported skip receives its own verdict.
 * @evidence contracts/testing.md#independent-expectations Cell requirements are listed independently of callback calls. The SDK compares installed files to the authored direct tarball edges and to native build output. The wrong native executable and missing required package controls use real files and Node resolution.
 * @evidence contracts/testing.md#distinguishing-cases The Node floor, stable release and Node 24 hosts have distinct entries. Windows includes junctions and command wrappers. The Linux x64 target owns the independent project-local TypeScript leaves and explicitly records the unsupported backend activation.
 * @evidence contracts/testing.md#execution-ownership The --boundary-cell selector of the ordinary test-e2e entry calls this function. The individual operations own their product executions. The receipt verifier owns the completed-cell marker.
 * @evidence contracts/e2e.md#necessary-boundary The packed package must resolve native optional dependencies and start the actual platform binaries and Node hosts. Source units cannot establish the selected tarball bytes, process dispatch or native loader behavior.
 * @evidence contracts/e2e.md#shared-execution Four tarballs and one root install prepare SDK inputs for the selected domain operations. The dual-target lane installs one separate TypeScript alias leaf to exercise project-local selection. The domain owners prepare distinct artifacts when their dependency graph differs.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Paths resolve inside a fresh owned consumer. Each callback owns its mutable fixture and child lifetimes. Cleanup failures are preserved with case failures. A callback may retain a root with unknown process retirement and fail the verdict.
 * @evidence contracts/e2e.md#preserved-coverage The rehearsal leaves the legacy entry and its cases callable. The packaging migration inventory records the candidate owners and assertions that still need old-path execution.
 */
export async function runCandidateBoundaries(cell: string): Promise<void> {
  assert.ok(
    Object.hasOwn(PLANS, cell),
    `Unknown candidate boundary cell: ${cell}`,
  );
  const selected = cell as keyof typeof PLANS;
  const repository = path.resolve(import.meta.dirname, "../../../..");
  const host = selected === "linux-x64-typescript-7.1" ? "linux-x64" : selected;
  assert.equal(
    `${process.platform}-${process.arch}`,
    host,
    `Boundary cell ${cell} host`,
  );
  const exactNode = process.env.TTSC_BOUNDARY_NODE_VERSION;
  assert.match(
    exactNode ?? "",
    /^\d+\.\d+\.\d+$/,
    "Select an exact boundary Node version",
  );
  assert.equal(
    process.versions.node,
    exactNode,
    `Boundary cell ${cell} Node version`,
  );
  if (selected === "linux-arm64") {
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(repository, "packages/ttsc/package.json"),
        "utf8",
      ),
    );
    assert.equal(
      manifest.engines.node.trim().match(/^>=\s*(\d+\.\d+\.\d+)$/)?.[1],
      exactNode,
    );
  } else if (selected !== "darwin-arm64") {
    assert.match(
      process.versions.node,
      /^24\./,
      `Boundary cell ${cell} requires Node 24`,
    );
  }
  const traceRoot = process.env.TTSC_E2E_TRACE;
  const emit = (record: object): void => {
    if (traceRoot)
      fs.appendFileSync(
        path.join(traceRoot, "candidate-boundaries.jsonl"),
        JSON.stringify({ cell, ...record }) + "\n",
      );
  };
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  emit({
    type: "cell",
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    commit,
  });
  const skipReasons: Readonly<Record<string, string>> = {
    "watch-directory-alias": "directory alias unavailable",
    "packaging.windows-short-cwd":
      "8.3 alias unavailable on the consumer volume",
  };
  const traceCase = CaseReceipts.trace(`boundary:${cell}`);
  const caseIds = [...COMMON, ...PLANS[selected]];
  const receipts = new CaseReceipts({
    expected: caseIds.map((id) =>
      id === "evidence.backend" && selected === "linux-x64-typescript-7.1"
        ? { id, skipReason: EVIDENCE_SKIP, skipRequired: true }
        : { id, skipReason: skipReasons[id] },
    ),
    observe: (receipt) => {
      traceCase(receipt);
      const { id, elapsedMs, status } = receipt;
      console.info(`${id}: ${status} (${elapsedMs.toFixed(1)} ms)`);
      emit({
        ...receipt,
        type: "case",
        ...(status === "failed" ? { error: String(receipt.error) } : {}),
      });
    },
  });
  const run = (
    id: string,
    operation: () =>
      | void
      | false
      | { skip: string }
      | Promise<void | false | { skip: string }>,
  ) => receipts.run(id, operation);
  const consumer = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-cli-smoke-"));
  let installed: InstalledSdk.Workspace | undefined;
  let projects: Readonly<Record<"7.0" | "7.1", string>> | undefined;
  let graph71: ReturnType<typeof InstalledSdk.verifyGraph> | undefined;
  let retainReason: string | undefined;
  const failures: unknown[] = [];
  const retain = (reason: string): void => {
    retainReason ??= reason;
  };
  const group = async (operation: () => Promise<void>): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      failures.push(error);
    }
  };
  try {
    await run("packaging.install", () => {
      installed = InstalledSdk.prepare(consumer, repository, retain);
    });
    const sdk = installed;
    let binaries: ReturnType<typeof InstalledSdk.verifyDefaultBinaries> = [];
    if (sdk) {
      await run("packaging.native-identity", () => {
        binaries = InstalledSdk.verifyDefaultBinaries(sdk);
      });
      await run("packaging.reject-candidate", () =>
        InstalledSdk.verifyNegativeControls(sdk),
      );
      if (selected === "linux-x64-typescript-7.1") {
        await run("packaging.typescript-targets", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/source-plugin/case_installed_ttsc_builds_each_typescript_line_against_its_own_compiler");
          projects =
            test.case_installed_ttsc_builds_each_typescript_line_against_its_own_compiler(
              {
                consumer: sdk.root,
                sdk: sdk.sdk,
                repository,
                pnpm: sdk.pnpm,
                observe: (receipt) =>
                  emit({ type: "compiler-target", ...receipt }),
              },
            );
        });
        const targets = projects;
        if (targets) {
          await run("packaging.compiler-outputs", () =>
            verifyInstalledCompilerOutputs(sdk, targets),
          );
          await run("packaging.publisher-refusal-7.1", () =>
            verifyInstalledPublisherRefusal({
              project: targets["7.1"],
              launcher: sdk.installedTtsc,
              helper: path.join(sdk.platform, "bin", `ttsc-cache${sdk.suffix}`),
            }),
          );
          await run("packaging.graph-producers", async () => {
            graph71 = InstalledSdk.verifyGraph(sdk, "7.1", targets["7.1"]);
            binaries.push(graph71);
            const test =
              await import("../features/graph/os-boundaries/platform/case_installed_graph_runs_the_producer_of_each_typescript_line");
            test.case_installed_graph_runs_the_producer_of_each_typescript_line(
              {
                graph: sdk.graph,
                graphPlatform: sdk.graphPlatform,
                projects: targets,
              },
            );
          });
        }
      }
      const project =
        selected === "linux-x64-typescript-7.1" ? projects?.["7.1"] : sdk.root;
      if (project) {
        await run("runtime.installed", async () => {
          const test = await import("./runtimeInstalledBoundary");
          await test.runtimeInstalledBoundary({
            root: project,
            installedTtsx: sdk.installedTtsx,
            retain,
          });
        });
        if (
          selected === "win32-x64" ||
          selected === "linux-x64-typescript-7.1"
        ) {
          await run("compiler.lsp.transport", async () => {
            const test = await import("../boundaries/case_lsp_transport");
            await test.case_lsp_transport({
              launcher: sdk.installedServer,
              cwd: project,
              retain,
            });
          });
        }
      }
      const compiler = sdk.requireInstalled("typescript/package.json") as {
        version: string;
        gitHead?: string;
      };
      emit({
        type: "sdk",
        ...sdk.counts,
        binaries,
        compiler: {
          version: compiler.version,
          gitHead: compiler.gitHead ?? null,
        },
      });
      if (selected !== "linux-x64-typescript-7.1") {
        await run("packaging.compiler-volume-case", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/platform/case_installed_compiler_resolves_case_only_imports_with_its_host_policy");
          const policy = sdk.requireInstalled("ttsc/tsconfig");
          test.case_installed_compiler_resolves_case_only_imports_with_its_host_policy(
            policy.compilerUsesCaseSensitiveFileNames,
            sdk.installedTtsc,
            sdk.root,
          );
        });
        await group(async () => {
          for (const operation of installedSdkBoundaries(sdk))
            await run(operation.id, operation.run);
        });
      }
      if (selected === "win32-x64") {
        await run("graph.transport", async () => {
          const graph = binaries.find((binary) => binary.name === "ttscgraph");
          assert.ok(
            graph,
            "Prepared SDK did not verify the default Graph executable",
          );
          const test = await import("../boundaries/test_e2e_graph_boundary");
          await test.test_e2e_graph_boundary({
            launcher: path.join(sdk.graph, "lib/bin.js"),
            binary: graph.physical,
          });
        });
        await run("packaging.windows-junction-go", () =>
          GoBoundary.run("ttsc", "./driver/windowsjunction", [
            "TestCreateTreatsPathsAsData",
          ]),
        );
        await run("packaging.windows-runtime-junction", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/ttsx-runtime/case_ttsx_virtual_layout_junctions_symlinked_directory_entries_on_windows");
          await test.case_ttsx_virtual_layout_junctions_symlinked_directory_entries_on_windows(
            sdk.installedTtsx,
            sdk.root,
          );
        });
        await run("packaging.windows-short-cwd", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/compiler/case_ttsc_relates_output_paths_through_a_windows_short_cwd");
          const covered =
            test.case_ttsc_relates_output_paths_through_a_windows_short_cwd(
              sdk.installedTtsc,
              sdk.root,
            );
          return covered
            ? undefined
            : { skip: "8.3 alias unavailable on the consumer volume" };
        });
        await run("packaging.windows-editor-install-shim", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/ttscserver/case_vscode_install_command_preserves_arguments_through_real_windows_shim");
          await test.case_vscode_install_command_preserves_arguments_through_real_windows_shim();
        });
        await run("packaging.windows-editor-server-shim", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/ttscserver/case_vscode_server_launch_command_spawns_windows_command_shim");
          await test.case_vscode_server_launch_command_spawns_windows_command_shim();
        });
      } else if (selected === "linux-x64-typescript-7.1" && project) {
        await group(async () => {
          const { utilityBoundaries } =
            await import("../boundaries/utility/utilityBoundaries");
          for (const operation of utilityBoundaries({
            root: project,
            ttsc: sdk.installedTtsc,
            ttsx: sdk.installedTtsx,
            retain,
          }))
            await run(operation.id, operation.run);
        });
      }
    }

    if (selected !== "linux-x64-typescript-7.1") {
      await group(async () => {
        const { watchBoundaries } = await import("./watchBoundaries");
        await watchBoundaries(selected, run);
      });
    }
    if (selected === "win32-x64" || selected === "linux-x64-typescript-7.1") {
      const sdk = installed;
      if (sdk)
        await run("graph.native-lifetimes", async () => {
          const test =
            await import("../boundaries/test_e2e_graph_native_lifetimes");
          const { TtscGraphLinePeer } = sdk.requireInstalled(
            path.join(sdk.graph, "lib", "model", "TtscGraphLinePeer.js"),
          );
          await test.test_e2e_graph_native_lifetimes(TtscGraphLinePeer.open);
        });
      await run("evidence.consumer", async () => {
        const test = await import("../boundaries/test_e2e_evidence_boundary");
        await test.test_e2e_evidence_boundary();
      });
    }
    if (selected === "win32-x64") {
      await run("metro.worker-session", async () => {
        const test =
          await import("../boundaries/test_e2e_metro_worker_session");
        await test.test_e2e_metro_worker_session();
      });
      const sdk = installed;
      if (sdk)
        await run("evidence.backend", async () => {
          const test = await import("../features/test_e2e_evidence_batch");
          return test.test_e2e_evidence_batch(sdk.archives);
        });
    }
    if (selected === "linux-x64-typescript-7.1") {
      await group(async () => {
        const { runNativePluginBoundary } =
          await import("../internal/ttsc/runNativePluginBoundary");
        await runNativePluginBoundary(run);
      });
      const sdk = installed;
      const binary = graph71?.physical;
      if (sdk && binary) {
        const options = {
          launcher: path.join(sdk.graph, "lib/bin.js"),
          binary,
        };
        await run("graph.transport", async () => {
          const test = await import("../boundaries/test_e2e_graph_boundary");
          await test.test_e2e_graph_boundary(options);
        });
        await run("graph.mapper-permission", async () => {
          const test =
            await import("../features/graph/scenes/case_graph_content_mappers_require_invocation_permission");
          await test.case_graph_content_mappers_require_invocation_permission(
            options,
          );
        });
      }
      const project = projects?.["7.1"];
      if (project) {
        await run("evidence.backend", () => {
          const requireFromProject = createRequire(
            path.join(project, "package.json"),
          );
          const native = requireFromProject(
            "@typescript/native/package.json",
          ) as { version: string };
          assert.match(
            native.version,
            /^7\.1\./,
            "Observe the unsupported Evidence consumer target",
          );
          return { skip: EVIDENCE_SKIP };
        });
        await group(async () => {
          const { unpluginBoundaries } =
            await import("../boundaries/unpluginBoundaries");
          await unpluginBoundaries(run, {
            project,
            version: "7.1.0-dev",
            retain,
          });
        });
      }
    }
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await BatchWorkspace.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      if (retainReason)
        throw new Error(`Retaining candidate ${consumer}: ${retainReason}`);
      const remove = () => {
        fs.rmSync(consumer, { recursive: true });
        assert.equal(fs.existsSync(consumer), false);
      };
      if (installed) installed.archives.close(remove);
      else remove();
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    receipts.verify();
  } catch (error) {
    failures.push(error);
  }
  if (failures.length)
    throw new AggregateError(failures, `Boundary cell ${cell} failed`);
  emit({ type: "complete", cases: caseIds.length });
}
