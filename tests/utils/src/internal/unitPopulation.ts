/**
 * What the unit runner expects of particular cases, by test name.
 *
 * `skips` lists each case that may return `false`, with the platforms on which
 * it must. A skip anywhere else fails the run, and so does a listed case that
 * runs where it should skip.
 */
export const unitPopulation: {
  skips: Readonly<Record<string, readonly NodeJS.Platform[]>>;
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
    test_workspace_project_checks_keep_checking_after_an_unrepresentable_config:
      ["win32", "darwin"],
  },
};
