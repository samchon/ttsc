import assert from "node:assert/strict";

import { test_plugin_corpus_ttsx_check_plugin_pass_leaves_build_info_untouched } from "../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_ttsx_check_plugin_pass_leaves_build_info_untouched";
import { test_plugin_corpus_ttsx_nested_project_reuses_the_prepared_workspace_cache } from "../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_ttsx_nested_project_reuses_the_prepared_workspace_cache";
import { test_plugin_corpus_ttsx_register_executes_source_plugin_output_end_to_end } from "../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_ttsx_register_executes_source_plugin_output_end_to_end";
import { test_plugin_corpus_ttsx_runs_a_host_that_declares_no_emit_provenance } from "../features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_ttsx_runs_a_host_that_declares_no_emit_provenance";
import { test_plugin_corpus_ttsx_check_host_accepts_sibling_sources_without_rootdir } from "../features/ttsc/native-plugins/corpus-ttsc/test_plugin_corpus_ttsx_check_host_accepts_sibling_sources_without_rootdir";
import { test_ttsc_lint_config_evaluator_keeps_bootstrap_out_of_the_parent_descriptor_channel } from "../features/ttsc/native-plugins/utility/test_ttsc_lint_config_evaluator_keeps_bootstrap_out_of_the_parent_descriptor_channel";
import { test_ttsc_lint_descriptor_tracks_external_discovery_candidates } from "../features/ttsc/native-plugins/utility/test_ttsc_lint_descriptor_tracks_external_discovery_candidates";
import { test_ttsx_esm_resolution_preserves_specifiers_and_non_import_text_in_one_host } from "../features/ttsc/ttsx-runtime/node-compatibility/test_ttsx_esm_resolution_preserves_specifiers_and_non_import_text_in_one_host";
import { test_ttsx_keeps_a_commonjs_entry_the_main_module_under_an_import_preload } from "../features/ttsc/ttsx-runtime/node-compatibility/test_ttsx_keeps_a_commonjs_entry_the_main_module_under_an_import_preload";
import { test_ttsx_runs_a_javascript_entry_with_its_own_argv } from "../features/ttsc/ttsx-runtime/node-compatibility/test_ttsx_runs_a_javascript_entry_with_its_own_argv";
import { test_ttsx_runs_the_entry_as_the_main_module } from "../features/ttsc/ttsx-runtime/node-compatibility/test_ttsx_runs_the_entry_as_the_main_module";
import { test_commonjs_runtime_corpus_preserves_source_ownership_across_project_profiles } from "../features/ttsc/ttsx-runtime/test_commonjs_runtime_corpus_preserves_source_ownership_across_project_profiles";
import { test_external_response_provenance_preserves_the_actual_producer } from "../features/ttsc/ttsx-runtime/test_external_response_provenance_preserves_the_actual_producer";
import { test_runner_corpus_invalid_tsconfig_prevents_entry_execution } from "../features/ttsc/ttsx-runtime/test_runner_corpus_invalid_tsconfig_prevents_entry_execution";
import { test_ttsx_and_ttsc_follow_a_forwarded_root_dir } from "../features/ttsc/ttsx-runtime/test_ttsx_and_ttsc_follow_a_forwarded_root_dir";
import { test_ttsx_beside_a_register_host_does_not_wait_for_its_build } from "../features/ttsc/ttsx-runtime/test_ttsx_beside_a_register_host_does_not_wait_for_its_build";
import { test_ttsx_checks_a_typescript_file_the_program_generates_before_running_it } from "../features/ttsc/ttsx-runtime/test_ttsx_checks_a_typescript_file_the_program_generates_before_running_it";
import { test_ttsx_checks_the_project_before_restoring_an_entry_outside_include } from "../features/ttsc/ttsx-runtime/test_ttsx_checks_the_project_before_restoring_an_entry_outside_include";
import { test_ttsx_classifies_a_symlinked_entry_from_the_target_package_type } from "../features/ttsc/ttsx-runtime/test_ttsx_classifies_a_symlinked_entry_from_the_target_package_type";
import { test_ttsx_classifies_the_entry_by_a_forwarded_module_flag } from "../features/ttsc/ttsx-runtime/test_ttsx_classifies_the_entry_by_a_forwarded_module_flag";
import { test_ttsx_decorator_orphan_reexports_honor_the_owning_project } from "../features/ttsc/ttsx-runtime/test_ttsx_decorator_orphan_reexports_honor_the_owning_project";
import { test_ttsx_executes_standard_decorators_in_source_dependencies } from "../features/ttsc/ttsx-runtime/test_ttsx_executes_standard_decorators_in_source_dependencies";
import { test_ttsx_follows_directory_references_nested_solutions_and_cycles } from "../features/ttsc/ttsx-runtime/test_ttsx_follows_directory_references_nested_solutions_and_cycles";
import { test_ttsx_forwards_an_unknown_flag_to_tsgo } from "../features/ttsc/ttsx-runtime/test_ttsx_forwards_an_unknown_flag_to_tsgo";
import { test_ttsx_manifest_less_child_runs_the_edited_source_on_the_next_run } from "../features/ttsc/ttsx-runtime/test_ttsx_manifest_less_child_runs_the_edited_source_on_the_next_run";
import { test_ttsx_no_plugins_skips_plugin_loading } from "../features/ttsc/ttsx-runtime/test_ttsx_no_plugins_skips_plugin_loading";
import { test_ttsx_preserves_custom_node_builtin_remaps } from "../features/ttsc/ttsx-runtime/test_ttsx_preserves_custom_node_builtin_remaps";
import { test_ttsx_reclaims_the_directory_of_a_force_terminated_run } from "../features/ttsc/ttsx-runtime/test_ttsx_reclaims_the_directory_of_a_force_terminated_run";
import { test_ttsx_register_executes_excluded_standard_decorators } from "../features/ttsc/ttsx-runtime/test_ttsx_register_executes_excluded_standard_decorators";
import { test_ttsx_reports_a_type_error_in_an_entry_the_project_include_excludes } from "../features/ttsc/ttsx-runtime/test_ttsx_reports_a_type_error_in_an_entry_the_project_include_excludes";
import { test_ttsx_resolves_config_dir_paths_for_an_installed_package_root } from "../features/ttsc/ttsx-runtime/test_ttsx_resolves_config_dir_paths_for_an_installed_package_root";
import { test_ttsx_reuses_a_build_after_a_manifest_edit_the_compiler_never_reads } from "../features/ttsc/ttsx-runtime/test_ttsx_reuses_a_build_after_a_manifest_edit_the_compiler_never_reads";
import { test_ttsx_runs_a_generated_file_with_the_referenced_project_that_owns_it } from "../features/ttsc/ttsx-runtime/test_ttsx_runs_a_generated_file_with_the_referenced_project_that_owns_it";
import { test_ttsx_runs_a_source_file_the_entry_generates_at_runtime } from "../features/ttsc/ttsx-runtime/test_ttsx_runs_a_source_file_the_entry_generates_at_runtime";
import { test_ttsx_runs_an_entry_that_is_itself_a_symlink } from "../features/ttsc/ttsx-runtime/test_ttsx_runs_an_entry_that_is_itself_a_symlink";
import { test_ttsx_runs_an_entry_with_the_referenced_project_that_owns_it } from "../features/ttsc/ttsx-runtime/test_ttsx_runs_an_entry_with_the_referenced_project_that_owns_it";
import { test_ttsx_runs_an_excluded_entry_under_the_project_compiler_options } from "../features/ttsc/ttsx-runtime/test_ttsx_runs_an_excluded_entry_under_the_project_compiler_options";
import { test_ttsx_serves_a_files_listed_source_outside_the_tsconfig_directory } from "../features/ttsc/ttsx-runtime/test_ttsx_serves_a_files_listed_source_outside_the_tsconfig_directory";
import { test_ttsx_serves_a_source_whose_twin_has_another_typescript_extension } from "../features/ttsc/ttsx-runtime/test_ttsx_serves_a_source_whose_twin_has_another_typescript_extension";
import { test_ttsx_standard_decorators_in_orphans_do_not_cache_imported_values } from "../features/ttsc/ttsx-runtime/test_ttsx_standard_decorators_in_orphans_do_not_cache_imported_values";
import { test_ttsx_stops_on_a_type_error_in_a_required_source_no_checked_build_covered } from "../features/ttsc/ttsx-runtime/test_ttsx_stops_on_a_type_error_in_a_required_source_no_checked_build_covered";
import { test_ttsx_virtual_layout_mirrors_a_file_symlink_project_entry } from "../features/ttsc/ttsx-runtime/test_ttsx_virtual_layout_mirrors_a_file_symlink_project_entry";
import { enterScenarioTemporaryParent } from "../internal/enterScenarioTemporaryParent";

type BoundaryCell =
  | "win32-x64"
  | "linux-arm64"
  | "darwin-arm64"
  | "linux-x64-typescript-7.1";

type Runner = (
  id: string,
  operation: () => void | Promise<void | { skip: string }>,
) => Promise<void>;

/**
 * Run the named `ttsx` runtime boundaries that require real launcher, loader,
 * filesystem-link, signal or native-plugin connections beyond the installed SDK
 * contract cases.
 *
 * 1. Enter a private temporary parent outside the checkout for the cases whose
 *    projects would find the repository's workspace there. Projects from
 *    `ProjectFixtures` lie outside on their own.
 * 2. Dispatch each named boundary owned by the selected CI cell.
 * 3. Restore the temporary environment variables after all cell boundaries finish.
 *
 * @evidence contracts/testing.md#behavioral-verification Each named boundary awaits real `ttsx`, `ttsc`, `ttsc/register` and native plugin/compiler child processes and retains every original stdout, stderr, status, map and filesystem assertion.
 * @evidence contracts/testing.md#independent-expectations All output literals, exit codes, decorator arities, source-map coordinates and filesystem markers are independently authored in the owned boundary bodies.
 * @evidence contracts/testing.md#distinguishing-cases Native plugins, CommonJS profiles, ESM specifier resolution, owner lifecycles, external response provenance, decorators, frontdoor options, project references, excluded/generated roots, symlink/module resolution and stored-build reuse across manifest edits each carry distinct receipts balanced across capable CI cells.
 * @evidence contracts/testing.md#execution-ownership `runCandidateBoundaries` invokes this dispatcher once per cell with the cell's receipt observer; every registered ID matches `migration/ci-coverage.json`.
 * @evidence contracts/e2e.md#necessary-boundary Each boundary exercises real Node module hooks, child-process inheritance, native compiler invocation, POSIX file symlinks or Go source-plugin hosts that portable units cannot substitute for.
 * @evidence contracts/e2e.md#shared-execution Cohesive runtime boundaries share the private temporary parent and prepared Go build cache while keeping mutable project fixtures isolated per case.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity `enterScenarioTemporaryParent` isolates default workspace discovery from the repository checkout and always restores the previous temp variables in `finally`.
 * @evidence contracts/e2e.md#preserved-coverage All promoted `ttsx-runtime` boundaries and both previously unexecuted canonical-profile boundaries (`esm-specifiers` and forwarded `rootDir`) execute under explicit named receipts with zero silent skips on capable POSIX hosts.
 */
export async function runtimeBoundaries(
  cell: BoundaryCell,
  run: Runner,
): Promise<void> {
  const inScenarioParent = async (operation: () => unknown): Promise<void> => {
    const restore = enterScenarioTemporaryParent();
    try {
      await operation();
    } finally {
      restore();
    }
  };

  if (cell === "linux-x64-typescript-7.1") {
    await run("utility/lint-descriptor-isolation", () =>
      inScenarioParent(() => {
        test_ttsc_lint_config_evaluator_keeps_bootstrap_out_of_the_parent_descriptor_channel();
        test_ttsc_lint_descriptor_tracks_external_discovery_candidates();
      }),
    );
    await run("runtime.native-plugins", () =>
      inScenarioParent(() => {
        test_plugin_corpus_ttsx_check_plugin_pass_leaves_build_info_untouched();
        test_plugin_corpus_ttsx_nested_project_reuses_the_prepared_workspace_cache();
        test_plugin_corpus_ttsx_register_executes_source_plugin_output_end_to_end();
        test_plugin_corpus_ttsx_runs_a_host_that_declares_no_emit_provenance();
        test_plugin_corpus_ttsx_check_host_accepts_sibling_sources_without_rootdir();
      }),
    );
  }

  if (cell === "linux-arm64") {
    await run("runtime.commonjs-profiles", () =>
      inScenarioParent(() =>
        test_commonjs_runtime_corpus_preserves_source_ownership_across_project_profiles(),
      ),
    );
    await run("runtime.esm-specifiers", () =>
      inScenarioParent(() => {
        test_ttsx_esm_resolution_preserves_specifiers_and_non_import_text_in_one_host();
      }),
    );
    await run("runtime.owner-lifecycle", () =>
      inScenarioParent(async () => {
        await test_ttsx_reclaims_the_directory_of_a_force_terminated_run();
        test_ttsx_manifest_less_child_runs_the_edited_source_on_the_next_run();
      }),
    );
  }

  if (cell === "darwin-arm64") {
    await run("compiler.external-response-provenance", () =>
      inScenarioParent(() => {
        test_external_response_provenance_preserves_the_actual_producer();
      }),
    );
    await run("runtime.decorators", () =>
      inScenarioParent(() => {
        test_ttsx_decorator_orphan_reexports_honor_the_owning_project();
        test_ttsx_executes_standard_decorators_in_source_dependencies();
        test_ttsx_register_executes_excluded_standard_decorators();
        test_ttsx_standard_decorators_in_orphans_do_not_cache_imported_values();
      }),
    );
    await run("runtime.frontdoor-options", () =>
      inScenarioParent(() => {
        test_ttsx_keeps_a_commonjs_entry_the_main_module_under_an_import_preload();
        test_ttsx_runs_a_javascript_entry_with_its_own_argv();
        test_ttsx_runs_the_entry_as_the_main_module();
        test_runner_corpus_invalid_tsconfig_prevents_entry_execution();
        test_ttsx_forwards_an_unknown_flag_to_tsgo();
        test_ttsx_no_plugins_skips_plugin_loading();
        test_ttsx_preserves_custom_node_builtin_remaps();
      }),
    );
    await run("runtime.project-references", () =>
      inScenarioParent(() => {
        test_ttsx_follows_directory_references_nested_solutions_and_cycles();
        test_ttsx_runs_an_entry_with_the_referenced_project_that_owns_it();
        test_ttsx_runs_a_generated_file_with_the_referenced_project_that_owns_it();
        test_ttsx_resolves_config_dir_paths_for_an_installed_package_root();
      }),
    );
    await run("runtime.excluded-and-generated", () =>
      inScenarioParent(() => {
        test_ttsx_reports_a_type_error_in_an_entry_the_project_include_excludes();
        test_ttsx_runs_an_excluded_entry_under_the_project_compiler_options();
        test_ttsx_checks_the_project_before_restoring_an_entry_outside_include();
        test_ttsx_stops_on_a_type_error_in_a_required_source_no_checked_build_covered();
        test_ttsx_checks_a_typescript_file_the_program_generates_before_running_it();
        test_ttsx_runs_a_source_file_the_entry_generates_at_runtime();
      }),
    );
    await run("runtime.module-and-symlinks", () =>
      inScenarioParent(() => {
        test_ttsx_classifies_the_entry_by_a_forwarded_module_flag();
        test_ttsx_serves_a_files_listed_source_outside_the_tsconfig_directory();
        test_ttsx_serves_a_source_whose_twin_has_another_typescript_extension();
        test_ttsx_and_ttsc_follow_a_forwarded_root_dir();
        assert.notEqual(
          test_ttsx_classifies_a_symlinked_entry_from_the_target_package_type(),
          false,
          "File symlinks are required on darwin-arm64",
        );
        assert.notEqual(
          test_ttsx_runs_an_entry_that_is_itself_a_symlink(),
          false,
          "File symlinks are required on darwin-arm64",
        );
        assert.notEqual(
          test_ttsx_virtual_layout_mirrors_a_file_symlink_project_entry(),
          false,
          "File symlinks are required on darwin-arm64",
        );
      }),
    );
    await run("runtime.build-reuse", async () => {
      test_ttsx_reuses_a_build_after_a_manifest_edit_the_compiler_never_reads();
      await test_ttsx_beside_a_register_host_does_not_wait_for_its_build();
    });
  }
}
