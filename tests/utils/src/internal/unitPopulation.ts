/**
 * What the unit runner expects of particular cases, by test name.
 *
 * `skips` lists each case that may return `false`, with the platforms on which
 * it must. A skip anywhere else fails the run, and so does a listed case that
 * runs where it should skip.
 *
 * `helpers` names each case whose subject is the state of a process, such as a
 * dead lock owner or a signal, with the reason. Only these may start a process,
 * and only a bare Node one; guardUnitProcesses refuses every other start.
 */
export const unitPopulation: {
  skips: Readonly<Record<string, readonly NodeJS.Platform[]>>;
  helpers: Readonly<Record<string, string>>;
} = {
  skips: {
    test_goroot_key_distinguishes_raw_filename_bytes: ["win32", "darwin"],
    test_javascriptruntimecapabilities_does_not_cache_mutable_wrappers: [
      "win32",
    ],
    test_lint_config_scratch_keeps_the_drive_of_the_config: ["linux", "darwin"],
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
  helpers: {
    test_test_executor_requires_each_named_case:
      "The runner's verdict is the exit code of the process it runs in.",
    test_test_run_root_reclaims_only_abandoned_runs:
      "A run is abandoned when the process that owns it has exited or was killed.",
    test_unit_worker_pool_settles_every_case_once:
      "The pool's outcomes come from the ends of real workers.",
  },
};
