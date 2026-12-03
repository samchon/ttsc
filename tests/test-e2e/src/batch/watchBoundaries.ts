import { TestProject } from "@ttsc/testing";
import fs from "node:fs";
import path from "node:path";

import { test_watch_native_compiler_topology } from "../boundaries/test_watch_native_compiler_topology";
import { test_ttsc_watch_rebuilds_for_a_plugin_module_outside_its_package } from "../features/ttsc/native-plugins/compiler/test_ttsc_watch_rebuilds_for_a_plugin_module_outside_its_package";
import { test_plugin_corpus_check_watch_keeps_resident_checks_beside_a_transform_plugin } from "../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_check_watch_keeps_resident_checks_beside_a_transform_plugin";
import { test_plugin_corpus_check_watch_reloads_changed_lint_config_contributors } from "../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_check_watch_reloads_changed_lint_config_contributors";
import { test_ttsc_watch_plugin_free_check_keeps_private_incremental_state } from "../features/ttsc/native-plugins/corpus-misc/test_ttsc_watch_plugin_free_check_keeps_private_incremental_state";
import { test_plugin_corpus_emit_watch_reuses_plugin_selection_until_config_changes } from "../features/ttsc/native-plugins/corpus-ttsc/test_plugin_corpus_emit_watch_reuses_plugin_selection_until_config_changes";
import { case_watch_topology_worker_owns_responsive_ordered_lifetimes } from "../features/ttsc/scenes/case_watch_topology_worker_owns_responsive_ordered_lifetimes";
import { case_watch_coalesces_changes_during_initial_refresh } from "../features/ttsc/watch/case_watch_coalesces_changes_during_initial_refresh";
import { test_watch_topology_classifies_config_and_plugin_reload_inputs } from "../features/ttsc/watch/test_watch_topology_classifies_config_and_plugin_reload_inputs";
import { test_watch_topology_registers_physical_watch_paths } from "../features/ttsc/watch/test_watch_topology_registers_physical_watch_paths";
import { test_directory_observer_watches_only_admitted_directories } from "../features/unplugin/native-plugins/transform/test_directory_observer_watches_only_admitted_directories";
import { test_linux_trackers_watch_no_package_tree } from "../features/unplugin/native-plugins/transform/test_linux_trackers_watch_no_package_tree";
import { test_linux_watch_helper_keeps_every_watch_honest } from "../features/unplugin/native-plugins/transform/test_linux_watch_helper_keeps_every_watch_honest";
import { test_watch_broker_hears_what_follows_ready } from "../features/unplugin/transform/test_watch_broker_hears_what_follows_ready";
import { TestUtilityPlugins } from "../internal/ttsc/internal/TestUtilityPlugins";
import { nativeWatchCorpus } from "./nativeWatchCorpus";
import { prepareNativeWatchProject } from "./prepareNativeWatchProject";
import { residentConfigCorpus } from "./residentConfigCorpus";
import type { scriptConfigGraphResident } from "./scriptConfigGraphCorpus";

/**
 * Verifies the host connections retained after watch policy moves to units.
 *
 * 1. Select the actual backend witnesses on each supported 7.0 host.
 * 2. Await each separate verdict and run the Linux helper and resident owners.
 *
 * @evidence contracts/testing.md#behavioral-verification Each named callback runs actual compiler, OS or IPC operations. Its receipt follows completed assertions and observes allowed alias capability skips.
 * @evidence contracts/testing.md#independent-expectations The existing boundary callbacks retain authored paths, literal diagnostics and actual child or backend retirement as their oracles. This registry selects them by the CI cell.
 * @evidence contracts/testing.md#distinguishing-cases The three native hosts retain actual watch delivery and compiler check state. Linux arm64 adds helper transport, startup coalescing, native Go and contributor changes, and separate check and emit sessions.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner passes the explicit cell and receipt operation. The test-ttsc and test-unplugin unit runners separately invoke their authored input and policy cases.
 * @evidence contracts/e2e.md#necessary-boundary Real filesystem mutation, child IPC and native compiler results depend on the actual OS, backend and package wiring outside the supplied-operation units.
 * @evidence contracts/e2e.md#shared-execution The compiler topology carrier copies only its graph and response fixture. The native watch and resident config share one isolated producer and cache without the whole BatchWorkspace installation.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each callback owns its allocation and child or subscription lifetimes. One tracked allocation owns the resident project and its sibling cache, and retains both when the watcher or raw host cannot join.
 * @evidence contracts/e2e.md#preserved-coverage The migration inventory names direct owners and retained protocol cases. The installed 7.1 cell uses its own watch and raw host receipts.
 */
export async function watchBoundaries(
  cell:
    | "win32-x64"
    | "linux-arm64"
    | "darwin-arm64"
    | "linux-x64-typescript-7.1",
  run: (
    id: string,
    action: () => void | false | Promise<void | false>,
  ) => Promise<void>,
): Promise<void> {
  if (cell === "linux-x64-typescript-7.1") return;
  await run("watch-compiler-topology", test_watch_native_compiler_topology);
  await run(
    "watch-plugin-source",
    test_watch_topology_classifies_config_and_plugin_reload_inputs,
  );
  await run(
    "watch-directory-alias",
    test_watch_topology_registers_physical_watch_paths,
  );
  await run(
    "watch-compiler-incremental-state",
    test_ttsc_watch_plugin_free_check_keeps_private_incremental_state,
  );
  await run("watch-broker", test_watch_broker_hears_what_follows_ready);
  if (cell !== "linux-arm64") return;
  await run(
    "watch-startup-coalescing",
    case_watch_coalesces_changes_during_initial_refresh,
  );
  await run(
    "watch-worker-transport",
    case_watch_topology_worker_owns_responsive_ordered_lifetimes,
  );
  await run(
    "watch-linux-helper",
    test_linux_watch_helper_keeps_every_watch_honest,
  );
  await run(
    "watch-linux-tracker-roots",
    test_linux_trackers_watch_no_package_tree,
  );
  await run(
    "watch-linux-shared-directories",
    test_directory_observer_watches_only_admitted_directories,
  );
  await run("watch-resident-inputs", watchResidentInputs);
  await run(
    "watch-resident-check-and-transform",
    test_plugin_corpus_check_watch_keeps_resident_checks_beside_a_transform_plugin,
  );
  await run(
    "watch-replace-contributor",
    test_plugin_corpus_check_watch_reloads_changed_lint_config_contributors,
  );
  await run(
    "watch-emit-selection",
    test_plugin_corpus_emit_watch_reuses_plugin_selection_until_config_changes,
  );
  await run("watch-native-go-inputs", () =>
    test_ttsc_watch_rebuilds_for_a_plugin_module_outside_its_package({
      recoverGoEnvironment: true,
    }),
  );
}

export namespace watchBoundaries {
  /**
   * Verifies ordered ScriptGraph failures and recovery in the installed raw
   * host.
   *
   * 1. Link the fixture to the utility SDK's existing lint producer.
   * 2. Borrow the completed loader graph for real resident config requests.
   *
   * @evidence contracts/testing.md#behavioral-verification The resident corpus sends real project-inputs frames through the installed compiler's lint driver. It observes failure and recovered dependency provenance in the same normal process.
   * @evidence contracts/testing.md#independent-expectations The utility fixture's authored resolver graph and real/link file transitions supply the earlier and later literal expected paths and statuses.
   * @evidence contracts/testing.md#distinguishing-cases A failing and repaired graph contrast with unchanged, edited real and edited linked config modules and with startup cache opt-out.
   * @evidence contracts/testing.md#execution-ownership The installed utility receipt calls this after the matching CLI epochs. The raw resident helper owns both processes and their completion.
   * @evidence contracts/e2e.md#necessary-boundary The real executable evaluator and native stdin reply must agree about current configuration bytes and dependency publication.
   * @evidence contracts/e2e.md#shared-execution The utility producer, cache and loader graph survive into both resident lifetimes. The failed and recovered graph requests share the normal resident.
   * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Only the utility's tracked root and cache namespace hold mutable inputs. An unresolved resident retains them through the caller's ownership callback.
   * @evidence contracts/e2e.md#preserved-coverage Keeps the original late ScriptGraph requests and their same-process restoration through the installed 7.1 route. The 7.0 watcher retains its own raw config controls.
   */
  export async function scriptConfigGraph(
    workspace: Parameters<typeof scriptConfigGraphResident>[0],
    target: Omit<
      NonNullable<Parameters<typeof residentConfigCorpus>[1]>,
      "scriptGraph"
    >,
  ): Promise<void> {
    const { root, cache, retain } = workspace;
    if (retain === undefined)
      throw new Error("The ScriptGraph project requires a retention owner");
    TestUtilityPlugins.seedPackages(path.join(root, "tools/native-watch"), [
      "lint",
    ]);
    await residentConfigCorpus(
      { allocatedRoot: root, root, cache, retain },
      { ...target, scriptGraph: workspace },
    );
  }
}

function watchResidentInputs(): Promise<void> {
  const allocated = TestProject.tmpdir("ttsc-native-resident-watch-");
  const owner = TestProject.physicalPath(allocated);
  const root = path.join(owner, "project");
  const cache = path.join(owner, "cache");
  fs.cpSync(
    path.join(
      TestProject.WORKSPACE_ROOT,
      "tests/test-e2e/fixtures/shared/tools/native-watch",
    ),
    path.join(root, "tools/native-watch"),
    { recursive: true },
  );
  prepareNativeWatchProject(root);
  fs.mkdirSync(cache);
  return nativeWatchCorpus(
    {
      allocatedRoot: allocated,
      root,
      cache,
      retain: (reason) =>
        TestProject.retainTemporaryDirectory(allocated, reason),
    },
    (pid) => fs.realpathSync.native(`/proc/${pid}/exe`),
  );
}
