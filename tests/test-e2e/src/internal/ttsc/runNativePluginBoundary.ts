import { TestProject } from "@ttsc/testing";

import { ensureExecutableGoToolchain } from "../../../../../packages/ttsc/lib/plugin/internal/source/ensureExecutableGoToolchain.js";
import { resolveGoCompiler } from "../../../../../packages/ttsc/lib/plugin/internal/source/resolveGoCompiler.js";
import { test_native_plugin_default_cache_transitions } from "../../boundaries/test_native_plugin_default_cache_transitions";
import { test_transform_async_joins_a_certified_edit_to_the_held_result } from "../../features/ttsc/api/test_transform_async_joins_a_certified_edit_to_the_held_result";
import { test_transform_async_shares_the_linked_lint_program } from "../../features/ttsc/api/test_transform_async_shares_the_linked_lint_program";
import { test_ttsccompiler_source_plugin_discovery_shares_one_project } from "../../features/ttsc/api/test_ttsccompiler_source_plugin_discovery_shares_one_project";
import { test_plugin_corpus_missing_go_toolchain_points_users_at_the_install_hint } from "../../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_missing_go_toolchain_points_users_at_the_install_hint";
import { test_plugin_missing_ttsc_export_condition_falls_back_to_default_entry } from "../../features/ttsc/native-plugins/corpus-misc/test_plugin_missing_ttsc_export_condition_falls_back_to_default_entry";
import { test_plugin_corpus_source_plugin_warm_load_proves_inputs_without_go_selection } from "../../features/ttsc/native-plugins/corpus-source/test_plugin_corpus_source_plugin_warm_load_proves_inputs_without_go_selection";
import { test_buildsourceplugin_builds_against_the_compiler_source_a_project_declares } from "../../features/ttsc/native-plugins/source-plugin/test_buildsourceplugin_builds_against_the_compiler_source_a_project_declares";
import { test_buildsourceplugin_ignores_the_repository_around_its_scratch } from "../../features/ttsc/native-plugins/source-plugin/test_buildsourceplugin_ignores_the_repository_around_its_scratch";
import { test_buildsourceplugin_waiter_recovers_when_holder_fails_and_releases } from "../../features/ttsc/native-plugins/source-plugin/test_buildsourceplugin_waiter_recovers_when_holder_fails_and_releases";
import { test_buildsourceplugin_waiter_reuses_binary_published_during_release } from "../../features/ttsc/native-plugins/source-plugin/test_buildsourceplugin_waiter_reuses_binary_published_during_release";
import { test_gobuildcache_prunes_lru_objects_outside_active_build_leases } from "../../features/ttsc/native-plugins/source-plugin/test_gobuildcache_prunes_lru_objects_outside_active_build_leases";
import { test_source_package_artifact_publisher_seals_real_builder_actions } from "../../features/ttsc/native-plugins/source-plugin/test_source_package_artifact_publisher_seals_real_builder_actions";
import { test_source_package_artifacts_selects_only_matching_admitted_packs } from "../../features/ttsc/native-plugins/source-plugin/test_source_package_artifacts_selects_only_matching_admitted_packs";
import { test_ttsc_descriptor_input_report_preserves_order_and_failure } from "../../features/ttsc/native-plugins/utility/test_ttsc_descriptor_input_report_preserves_order_and_failure";
import { test_loadprojectplugins_cjs_descriptor_defers_runtime_build_modules } from "../../features/ttsc/project/test_loadprojectplugins_cjs_descriptor_defers_runtime_build_modules";
import { test_loadprojectplugins_reports_the_directories_its_plugin_builds_key_on } from "../../features/ttsc/project/test_loadprojectplugins_reports_the_directories_its_plugin_builds_key_on";
import { test_loadprojectplugins_selected_record_root_contains_parent_descriptor_scratch } from "../../features/ttsc/project/test_loadprojectplugins_selected_record_root_contains_parent_descriptor_scratch";
import { test_loadprojectplugins_tracks_bun_esm_descriptor_dependencies } from "../../features/ttsc/project/test_loadprojectplugins_tracks_bun_esm_descriptor_dependencies";
import { test_plugin_descriptor_failures_propagate_and_cleanup_ttsx_temp } from "../../features/ttsc/project/test_plugin_descriptor_failures_propagate_and_cleanup_ttsx_temp";
import { verifyGeneratedWorkspaceBinary } from "./verifyGeneratedWorkspaceBinary";

type Boundary = () => void | false | Promise<void | false>;

/**
 * Run native plugin connections directly against the built workspace artifacts.
 *
 * Each registration is awaited with its original case name. Builds use the
 * supplied platform toolchain and the existing shared Go object cache where
 * their cold or changed plugin-cache assertions permit it.
 *
 * @evidence contracts/testing.md#behavioral-verification The registered callbacks execute the actual native builder, descriptor runtime, Go toolchain and lock owners. The receipt observer awaits each case and any thrown result keeps its case name and original cause.
 * @evidence contracts/testing.md#independent-expectations Each reused scenario already checks its authored output, invocation ledger, path identity, process status or failure diagnostic. The dispatcher adds no expectations derived from actual product output.
 * @evidence contracts/testing.md#distinguishing-cases Native cache selection, warm proof, artifact transport, toolchain delegation, Node and Bun descriptor delivery and process coordination each have a named callback. Direct package tests own portable key and cache policy.
 * @evidence contracts/testing.md#execution-ownership runCandidateBoundaries calls this function with its per-case receipt observer on the linux-x64-typescript-7.1 cell.
 * @evidence contracts/e2e.md#necessary-boundary The original callbacks observe published bytes, cross-process lock settlement and real selected SDK or descriptor execution. Direct calls to policy functions do not observe those results.
 * @evidence contracts/e2e.md#shared-execution The platform SDK and shared Go objects are borrowed once per run by compatible consumers. Private source, build and artifact-cache cells retain their cold, mutation and failure inputs. No callback requires the shared Metro, Graph or bundler workspace.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each callback keeps its own process, cache, mutation and fixture cleanup ownership. The dispatcher awaits each observed settlement before calling another. It propagates independent case failures in one aggregate.
 * @evidence contracts/e2e.md#preserved-coverage The native migration records capture the original executable assertions and their direct package-unit or named boundary owners across the four CI cells.
 */
export async function runNativePluginBoundary(
  observe: (name: string, operation: Boundary) => Promise<void> = async (
    _name,
    operation,
  ) => {
    await operation();
  },
): Promise<void> {
  const failures: Error[] = [];
  for (const [name, operation] of [
    ["native_sdk_delegation", verifyDelegation],
    ...[
      test_native_plugin_default_cache_transitions,
      test_plugin_corpus_missing_go_toolchain_points_users_at_the_install_hint,
      test_plugin_missing_ttsc_export_condition_falls_back_to_default_entry,
      test_loadprojectplugins_cjs_descriptor_defers_runtime_build_modules,
      test_loadprojectplugins_reports_the_directories_its_plugin_builds_key_on,
      test_loadprojectplugins_selected_record_root_contains_parent_descriptor_scratch,
      test_loadprojectplugins_tracks_bun_esm_descriptor_dependencies,
      test_plugin_descriptor_failures_propagate_and_cleanup_ttsx_temp,
      test_ttsc_descriptor_input_report_preserves_order_and_failure,
      test_plugin_corpus_source_plugin_warm_load_proves_inputs_without_go_selection,
      test_buildsourceplugin_builds_against_the_compiler_source_a_project_declares,
      test_buildsourceplugin_ignores_the_repository_around_its_scratch,
      test_source_package_artifacts_selects_only_matching_admitted_packs,
      test_source_package_artifact_publisher_seals_real_builder_actions,
      test_gobuildcache_prunes_lru_objects_outside_active_build_leases,
      test_buildsourceplugin_waiter_reuses_binary_published_during_release,
      test_buildsourceplugin_waiter_recovers_when_holder_fails_and_releases,
      test_ttsccompiler_source_plugin_discovery_shares_one_project,
      test_transform_async_shares_the_linked_lint_program,
      test_transform_async_joins_a_certified_edit_to_the_held_result,
    ].map((operation) => [operation.name, operation] as const),
  ] as const) {
    try {
      await observe(name, operation);
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "Native plugin boundaries failed");
}

function verifyDelegation(): void | false {
  const selected = resolveGoCompiler();
  ensureExecutableGoToolchain(selected.binary, selected.bundled);
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-native-go-delegation-"),
  );
  return verifyGeneratedWorkspaceBinary(root, selected.binary);
}
