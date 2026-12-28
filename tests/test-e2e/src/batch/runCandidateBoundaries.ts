import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CaseReceipts } from "../../../utils/src/CaseReceipts";
import { OpenWork } from "../../../utils/src/OpenWork";
import { GoBoundary } from "../internal/GoBoundary";
import { InstalledSdk } from "../internal/InstalledSdk";
import { installedSdkBoundaries } from "../internal/installedSdkBoundaries";
import { verifyInstalledPublisherRefusal } from "../internal/ttsc/verifyInstalledPublisherRefusal";
import { verifyInstalledCompilerOutputs } from "../internal/verifyInstalledCompilerOutputs";
import { BatchWorkspace } from "./BatchWorkspace";
import { CompanionBoundaries } from "./CompanionBoundaries";

type BoundaryCell =
  | "win32-x64"
  | "linux-arm64"
  | "darwin-arm64"
  | "linux-x64-typescript-7.1";

/**
 * Verifies each selected real boundary settles under its required runtime.
 *
 * 1. Validate the actual runner and runtime before preparing the candidate.
 * 2. Install the SDK once, then invoke the selected package and host owners.
 * 3. Run the cases of the ledger's `companion` lane beside them in a second
 *    process, which has no installed SDK.
 * 4. Verify the actual receipts against the required matrix and release inputs.
 *
 * Both processes follow this one function. A case outside the lane of its
 * process is passed over, so the ledger alone places a case. A companion case
 * that needs the installed SDK never runs and fails the companion.
 *
 * @evidence contracts/testing.md#behavioral-verification The candidate entry checks exact Node, OS and architecture. It invokes the actual default SDK locators and package/CLI/host checks; each awaited return, failure or supported skip receives its own verdict.
 * @evidence contracts/testing.md#independent-expectations Cell requirements are listed independently of callback calls. The SDK compares installed files to the authored direct tarball edges and to native build output. The wrong native executable and missing required package controls use real files and Node resolution.
 * @evidence contracts/testing.md#distinguishing-cases The Node floor, stable release and Node 24 hosts have distinct entries. Windows includes junctions and command wrappers. The Linux x64 target owns the independent project-local TypeScript leaves and explicitly records the unsupported backend activation.
 * @evidence contracts/testing.md#execution-ownership The --boundary-cell selector of the ordinary test-e2e entry calls this function. The individual operations own their product executions. The runner writes cell receipts below the writer directory so product trace readers see only writer records at its top level. Each process verifies the receipts of its own lane, and the first one writes the completed-cell marker only after the companion has passed. CI verifies that marker.
 * @evidence contracts/e2e.md#necessary-boundary The packed package must resolve native optional dependencies and start the actual platform binaries and Node hosts. Source units cannot establish the selected tarball bytes, process dispatch or native loader behavior.
 * @evidence contracts/e2e.md#shared-execution Four tarballs and one root install prepare SDK inputs for the selected domain operations. The dual-target lane installs one separate TypeScript alias leaf to exercise project-local selection. The domain owners prepare distinct artifacts when their dependency graph differs. The companion borrows the packed compiler archives and the run's Go objects instead of packing or compiling them again.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Paths resolve inside a fresh owned consumer. Each callback owns its mutable fixture and child lifetimes. Cleanup failures are preserved with case failures. A callback may retain a root with unknown process retirement and fail the verdict. The companion has its own shared workspace, plugin cache and temporary variables. It starts after the resident lifetime case, whose short real-time windows must not compete with it, and is joined before any shared input is released.
 * @evidence contracts/e2e.md#preserved-coverage The migration records name each assertion's executed unit or named boundary owner across the four CI cells.
 */
export async function runCandidateBoundaries(
  cell: string,
  companionRequest?: string,
): Promise<void> {
  const coverage = JSON.parse(
    fs.readFileSync(
      new URL("../../migration/ci-coverage.json", import.meta.url),
      "utf8",
    ),
  ) as {
    version: number;
    boundary: Record<
      BoundaryCell,
      { cases: (CaseReceipts.Expectation & { lane?: "companion" })[] }
    >;
  };
  assert.equal(coverage.version, 1, "Unsupported CI coverage ledger");
  assert.ok(
    Object.hasOwn(coverage.boundary, cell),
    `Unknown candidate boundary cell: ${cell}`,
  );
  const selected = cell as BoundaryCell;
  const lane = companionRequest === undefined ? undefined : "companion";
  const planned = coverage.boundary[selected].cases;
  const expected = planned.filter((item) => item.lane === lane);
  const elsewhere = new Set(
    planned.filter((item) => item.lane !== lane).map((item) => item.id),
  );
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
  const receiptFile = traceRoot
    ? path.join(traceRoot, "receipts", "candidate-boundaries.jsonl")
    : undefined;
  if (receiptFile) fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
  const emit = (record: object): void => {
    if (receiptFile)
      fs.appendFileSync(
        receiptFile,
        JSON.stringify({ cell, ...record }) + "\n",
      );
  };
  // The companion appends its cases to the file this row opened.
  if (lane === undefined)
    emit({
      type: "cell",
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      attempt: process.env.GITHUB_RUN_ATTEMPT,
      commit: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repository,
        encoding: "utf8",
      }).trim(),
    });
  const traceCase = CaseReceipts.trace(`boundary:${cell}`);
  const receipts = new CaseReceipts({
    expected,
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
  const run = async (
    id: string,
    operation: () =>
      | void
      | false
      | { skip: string }
      | Promise<void | false | { skip: string }>,
  ): Promise<void> => {
    if (elsewhere.has(id)) return;
    const ended = OpenWork.begin(`case ${id}`);
    try {
      await receipts.run(id, operation);
    } finally {
      ended();
    }
  };
  const consumer = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-cli-smoke-"));
  let installed: InstalledSdk.Workspace | undefined;
  let projects: Readonly<Record<"direct" | "7.1", string>> | undefined;
  let graph71: ReturnType<typeof InstalledSdk.verifyGraph> | undefined;
  let compiler71Version: string | undefined;
  let retainReason: string | undefined;
  let joinCompanion: (() => Promise<void>) | undefined;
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
      if (selected !== "linux-x64-typescript-7.1")
        await group(async () => {
          for (const operation of installedSdkBoundaries(sdk))
            await run(operation.id, operation.run);
        });
    }
    if (lane === undefined && elsewhere.size !== 0)
      joinCompanion = CompanionBoundaries.start(cell, sdk?.archives);
    if (sdk) {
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
                observe: (receipt) => {
                  if (receipt.line === "7.1")
                    compiler71Version = receipt.version;
                  emit({ type: "compiler-target", ...receipt });
                },
              },
            );
        });
        const targets = projects;
        if (targets) {
          await run("packaging.compiler-outputs", () =>
            verifyInstalledCompilerOutputs(sdk, targets),
          );
          await run("watch-installed-7.1", async () => {
            const { case_installed_compiler_watch } =
              await import("../boundaries/case_installed_compiler_watch");
            await case_installed_compiler_watch({
              launcher: sdk.installedTtsc,
              project: targets["7.1"],
              retain,
            });
          });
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
        let nativeCompiler: string | undefined;
        await run("packaging.unplugin-declarations", async () => {
          const { resolveTsgo } = sdk.fromSdk(
            path.join(sdk.sdk, "lib/compiler/internal/resolveTsgo.js"),
          ) as typeof import("../../../../packages/ttsc/lib/compiler/internal/resolveTsgo");
          nativeCompiler = resolveTsgo({ cwd: project, env: {} }).binary;
          const { verifyInstalledUnpluginDeclarations } =
            await import("../internal/verifyInstalledUnpluginDeclarations");
          await verifyInstalledUnpluginDeclarations(
            sdk,
            project,
            nativeCompiler,
          );
        });
        if (selected === "win32-x64" || selected === "linux-arm64")
          await run("source.publication", async () => {
            assert.ok(
              nativeCompiler,
              "Verified native compiler is unavailable",
            );
            const { case_source_publication } =
              await import("../boundaries/case_source_publication");
            await case_source_publication({
              project,
              installedTtsx: sdk.installedTtsx,
              compiler: nativeCompiler,
              retain,
            });
          });
        await run("runtime.installed", async () => {
          const test = await import("./runtimeInstalledBoundary");
          await test.runtimeInstalledBoundary({
            root: project,
            installedTtsx: sdk.installedTtsx,
            retain,
          });
        });
        await run("runtime.project-ownership", async () => {
          const { case_installed_runtime_project_ownership } =
            await import("../boundaries/case_installed_runtime_project_ownership");
          await case_installed_runtime_project_ownership({
            project,
            launcher: sdk.installedTtsx,
            retain,
          });
          const { case_installed_runtime_workspace_transforms } =
            await import("../boundaries/case_installed_runtime_workspace_transforms");
          case_installed_runtime_workspace_transforms({
            project,
            launcher: sdk.installedTtsx,
            retain,
          });
        });
        await run("runtime.workspace-type-gate", async () => {
          const {
            test_ttsx_fails_at_the_compile_gate_on_a_type_error_in_an_imported_workspace_package,
          } =
            await import("../features/ttsc/ttsx-runtime/test_ttsx_fails_at_the_compile_gate_on_a_type_error_in_an_imported_workspace_package");
          await test_ttsx_fails_at_the_compile_gate_on_a_type_error_in_an_imported_workspace_package(
            {
              project,
              launcher: sdk.installedTtsx,
              retain,
            },
          );
        });
        const runtime = {
          "win32-x64": { id: "runtime.cache-retarget", contract: "retarget" },
          "linux-x64-typescript-7.1": {
            id: "runtime.source-cache",
            contract: "cache",
          },
          "linux-arm64": { id: "runtime.frontdoors", contract: "frontdoors" },
          "darwin-arm64": { id: "runtime.maps", contract: "maps" },
        } as const;
        const { id, contract } = runtime[selected];
        await run(id, async () => {
          const { case_installed_runtime_contract } =
            await import("../boundaries/case_installed_runtime_contract");
          await case_installed_runtime_contract({
            root: project,
            installedTtsx: sdk.installedTtsx,
            retain,
            contract,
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
      }
      if (selected === "win32-x64") {
        await run("graph.transport", async () => {
          const graph = binaries.find(
            (binary) => binary.name === "ttscgraph-7.1",
          );
          assert.ok(
            graph,
            "Prepared SDK did not verify the default Graph executable",
          );
          const test = await import("../boundaries/test_e2e_graph_boundary");
          await test.test_e2e_graph_boundary({
            launcher: path.join(sdk.graph, "lib/bin.js"),
            binary: graph.physical,
            project: sdk.root,
            retain,
          });
        });
        await run(
          "test_plugin_corpus_missing_go_toolchain_points_users_at_the_install_hint",
          async () => {
            const test =
              await import("../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_missing_go_toolchain_points_users_at_the_install_hint");
            await test.test_plugin_corpus_missing_go_toolchain_points_users_at_the_install_hint();
          },
        );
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
        await run("packaging.windows-command-line", async () => {
          const test =
            await import("../features/ttsc/os-boundaries/process/case_windows_command_line_reaches_the_program_unchanged");
          test.case_windows_command_line_reaches_the_program_unchanged(
            sdk.installedTtsc,
          );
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
    if (selected === "linux-arm64") {
      await group(async () => {
        const { case_compiler_protocol_boundaries } =
          await import("../boundaries/case_compiler_protocol_boundaries");
        await case_compiler_protocol_boundaries(run);
      });
      await run("compiler.lsp.contributors", async () => {
        const { case_compiler_lsp_contributors } =
          await import("../boundaries/case_compiler_lsp_contributors");
        await case_compiler_lsp_contributors();
      });
      await run("compiler.resident-service", async () => {
        const { case_compiler_resident_service } =
          await import("../boundaries/case_compiler_resident_service");
        await case_compiler_resident_service();
      });
      await run("compiler.scripted-transport", async () => {
        const { test_e2e_compiler_stub } =
          await import("../features/test_e2e_compiler_stub");
        test_e2e_compiler_stub(
          new Set([
            "preserve.tsx",
            "response-frame",
            "ambiguous",
            "missing",
            "unsupported-shown-1",
            "react-native-nonjsx-.mts",
          ]),
        );
      });
      await run("runtime.workspace-corpus", async () => {
        const { test_e2e_runtime_batch } =
          await import("../features/test_e2e_runtime_batch");
        await test_e2e_runtime_batch();
      });
      await run("metro.workspace-corpus", async () => {
        const { test_e2e_metro_batch } =
          await import("../features/test_e2e_metro_batch");
        await test_e2e_metro_batch();
      });
    }
    if (selected === "darwin-arm64") {
      await run("unplugin.high-descriptors", async () => {
        const test =
          await import("../features/unplugin/native-plugins/transform/test_transformttsc_survives_high_darwin_descriptors");
        await test.test_transformttsc_survives_high_darwin_descriptors();
      });
      await run("unplugin.vite-compiler-watch", async () => {
        const {
          test_vite_compiler_watch_tracks_subscription_and_alias_boundaries,
        } =
          await import("../features/unplugin/native-plugins/adapters/test_vite_compiler_watch_tracks_subscription_and_alias_boundaries");
        await test_vite_compiler_watch_tracks_subscription_and_alias_boundaries();
      });
    }
    if (selected === "win32-x64" || selected === "linux-x64-typescript-7.1") {
      const sdk = installed;
      const project = selected === "win32-x64" ? sdk?.root : projects?.["7.1"];
      if (sdk && project) {
        const launcher = path.join(sdk.graph, "lib/bin.js");
        const binary =
          selected === "win32-x64"
            ? binaries.find((entry) => entry.name === "ttscgraph-7.1")?.physical
            : graph71?.physical;
        if (binary) {
          const target = { project, launcher, binary, retain };
          await run("graph.native-lifetimes", async () => {
            const test =
              await import("../boundaries/test_e2e_graph_native_lifetimes");
            const { TtscGraphLinePeer } = sdk.requireInstalled(
              path.join(sdk.graph, "lib", "model", "TtscGraphLinePeer.js"),
            );
            await test.test_e2e_graph_native_lifetimes(
              TtscGraphLinePeer.open,
              target,
            );
          });
          if (selected === "win32-x64")
            await run("graph.cold-publisher-lifetimes", async () => {
              const { test_e2e_graph_publisher_lifetimes } =
                await import("../boundaries/test_e2e_graph_publisher_lifetimes");
              await test_e2e_graph_publisher_lifetimes(target);
            });
        }
        await run("graph.capability-worker", async () => {
          const { test_e2e_graph_capability_boundary } =
            await import("../boundaries/test_e2e_graph_capability_boundary");
          test_e2e_graph_capability_boundary({
            project,
            sdkModule: sdk.requireInstalled.resolve("ttsc"),
            retain,
          });
        });
      }
      await run("evidence.consumer", async () => {
        const test = await import("../boundaries/test_e2e_evidence_boundary");
        await test.test_e2e_evidence_boundary();
      });
      const archives =
        companionRequest === undefined
          ? installed?.archives
          : CompanionBoundaries.receive(companionRequest);
      if (archives)
        await run("evidence.backend", async () => {
          const test = await import("../features/test_e2e_evidence_batch");
          await test.test_e2e_evidence_batch(archives);
        });
    }
    if (selected === "win32-x64") {
      await run("compiler.native-claim-recovery", async () => {
        const { case_compiler_dead_claim } =
          await import("../boundaries/case_compiler_dead_claim");
        await case_compiler_dead_claim();
      });
      await run("metro.worker-session-records", async () => {
        const test =
          await import("../boundaries/test_e2e_metro_worker_session");
        await test.test_e2e_metro_worker_session();
      });
      await run("metro.compiler-project-roots", async () => {
        const { test_metro_worker_preserves_compiler_project_roots } =
          await import("../boundaries/test_metro_worker_preserves_compiler_project_roots");
        await test_metro_worker_preserves_compiler_project_roots();
      });
      // After the Metro cases, whose plugin builds compiled its Go packages.
      await run("compiler.mapped-drive-config", async () => {
        const { case_compiler_mapped_drive_config } =
          await import("../boundaries/case_compiler_mapped_drive_config");
        return case_compiler_mapped_drive_config();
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
      const project = projects?.["7.1"];
      if (sdk && binary && project) {
        const options = {
          launcher: path.join(sdk.graph, "lib/bin.js"),
          binary,
          project,
          retain,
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
      if (project) {
        await group(async () => {
          assert.ok(
            compiler71Version,
            "The installed TypeScript 7.1 identity is unavailable",
          );
          const { unpluginBoundaries } =
            await import("../boundaries/unpluginBoundaries");
          await unpluginBoundaries(run, {
            project,
            version: compiler71Version,
            retain,
          });
          await run("unplugin.bun-content-mappers", async () => {
            assert.ok(sdk);
            const { test_bun_content_mapper_permissions_and_dependencies } =
              await import("../features/unplugin/native-plugins/adapters/test_bun_content_mapper_permissions_and_dependencies");
            test_bun_content_mapper_permissions_and_dependencies({
              root: sdk.root,
              retain,
            });
          });
        });
      }
    }
    await group(async () => {
      const { runtimeBoundaries } =
        await import("../boundaries/runtimeBoundaries");
      await runtimeBoundaries(selected, run);
    });
  } catch (error) {
    failures.push(error);
  } finally {
    const joined = OpenWork.begin(`companion process of ${cell}`);
    try {
      await joinCompanion?.();
    } catch (error) {
      failures.push(error);
    } finally {
      joined();
    }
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
    throw new AggregateError(
      failures,
      `Boundary cell ${cell}${lane === undefined ? "" : " companion"} failed`,
    );
  if (lane === undefined) emit({ type: "complete", cases: planned.length });
}
