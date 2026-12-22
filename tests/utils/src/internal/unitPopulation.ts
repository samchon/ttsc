/**
 * What the unit runner expects of particular cases, by test name.
 *
 * `skips` lists each case that may return `false`, with the platforms on which
 * it must. A skip anywhere else fails the run, and so does a listed case that
 * runs where it should skip.
 *
 * `slow` holds the expected seconds of the cases that take longest in CI. It
 * only starts them first, so a stale or missing entry costs time and nothing
 * else. The runner prints the slowest cases of every full run.
 */
export const unitPopulation: {
  skips: Readonly<Record<string, readonly NodeJS.Platform[]>>;
  slow: Readonly<Record<string, number>>;
} = {
  skips: {
    test_goroot_key_distinguishes_raw_filename_bytes: ["win32", "darwin"],
    test_javascriptruntimecapabilities_does_not_cache_mutable_wrappers: [
      "win32",
    ],
    test_lint_config_loader_uses_preexisting_cache_directory: [
      "linux",
      "darwin",
    ],
    test_lint_typed_config_keeps_lexical_volume_through_project_junction: [
      "linux",
      "darwin",
    ],
    test_lint_typed_config_uses_lexical_volume_when_temp_junction_crosses_drive:
      ["linux", "darwin"],
    test_materialize_makes_read_only_source_copies_writable_and_removable: [
      "win32",
    ],
    test_materialize_preserves_lexical_compiler_source_alias: [
      "win32",
      "darwin",
    ],
    test_runtime_clean_handler_refuses_a_denied_run_index: ["win32"],
    test_ttsx_waiting_for_another_run_ends_on_a_termination_signal: ["win32"],
    test_windows_case_status_ignores_native_directory_names: [
      "linux",
      "darwin",
    ],
    test_workspace_project_checks_keep_checking_after_an_unrepresentable_config:
      ["win32", "darwin"],
  },
  slow: {
    test_load_project_plugins_links_check_contributors_and_executable_host: 97,
    // Low on purpose: beside the first case, it would compile the same objects.
    test_runtime_dependency_check_incremental_and_rejection_reuse: 15,
    test_descriptor_and_capability_caches_accept_only_trusted_builtin_preloads: 46,
    test_plugin_build_environment_follows_toolchain_selection_files: 33,
    test_native_source_classification_uses_go_build_context: 30,
    test_watch_topology_preserves_native_cli_enum_and_operand_boundaries: 24,
    test_emit_after_a_passed_check_skips_the_compilers_second_check: 22,
    test_single_root_build_recovers_type_search_from_refused_cache: 22,
    test_native_build_rewrites_ts_extensions_and_reports_snapshot_diagnostics: 20,
    test_register_preserves_adopted_system_build_on_exit: 17,
    test_runtime_incremental_build_limits_check_lint_and_emit_to_affected_files: 16,
    test_pluginsourcestate_holds_only_while_its_go_toolchain_holds: 13,
    test_runtimebuildcache_admits_one_producer_per_request: 12,
    test_watch_topology_tracks_every_member_across_random_edits: 10,
    test_watch_topology_keeps_compiler_inputs_when_outdir_contains_project: 10,
    test_native_source_selection_reuses_recorded_answers_until_inputs_change: 10,
    test_witness_checks_share_observations_until_a_reading: 9,
    test_runtimebuildcache_recovers_adoption_after_a_worker_stops: 9,
    test_plugin_preparation_reuses_only_qualified_source_witnesses: 8,
    test_watch_topology_tracks_declared_missing_files_and_empty_globs: 7,
    test_register_prebuilds_and_caches_referenced_workspace_packages: 7,
    test_package_selection_is_recorded_and_recalled_with_a_declared_compiler_source: 7,
    test_package_selection_replays_its_workspace_when_a_variable_go_never_reads_changes: 6,
    test_capabilityresolutioncache_refuses_every_unproved_answer: 6,
    test_snapshot_reader_keeps_inputs_across_concurrent_compaction: 6,
    test_retirelockdirectory_bounds_cancelled_cleanup_without_false_retirement: 6,
    test_child_wait_after_a_wait_keeps_held_termination_signals: 6,
    test_native_predicates_survive_snapshot_compaction: 6,
  },
};
