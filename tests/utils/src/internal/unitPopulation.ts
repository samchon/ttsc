/**
 * What the unit runners expect of particular cases, by test name.
 *
 * `skips` lists each case that may skip, with the platforms on which it must. A
 * TypeScript case skips by returning `false`, a Go test by `t.Skip`; a Go
 * subtest is named as Go prints it. A skip anywhere else fails the run, and so
 * does a listed case that runs where it should skip.
 */
export const unitPopulation: {
  skips: Readonly<Record<string, readonly NodeJS.Platform[]>>;
} = {
  skips: {
    test_cache_collections_pass_over_what_they_may_not_read: ["win32"],
    test_goroot_key_distinguishes_raw_filename_bytes: ["win32", "darwin"],
    test_materialize_makes_read_only_source_copies_writable_and_removable: [
      "win32",
    ],
    test_materialize_preserves_lexical_compiler_source_alias: [
      "win32",
      "darwin",
    ],
    test_ownedtempdirectory_leaves_what_the_system_will_not_remove: ["win32"],
    test_runtime_clean_handler_refuses_a_denied_run_index: ["win32"],

    // Only Linux reaches an entry through an open folder, past the path limit.
    test_pruneplugincacheroot_goes_on_past_an_entry_it_cannot_look_up: [
      "win32",
      "darwin",
    ],

    // Only Windows has junctions.
    TestReloadFingerprintsReadAJunctionAsALink: ["linux", "darwin"],

    // Windows has no folder that can be listed and not entered.
    TestLSPReloadDirectoryThatCannotBeEnteredKeepsItsListing: ["win32"],

    // These need a folder where two spellings of a name are one file.
    TestCheckIncrementalReachesImportersOfARenamedSource: ["linux"],
    TestOverrideGlobMatchesAFileNamedThroughAMiscasedImport: ["linux"],
    TestOverrideGlobStoredCasePreservesCharacterClass: ["linux"],

    // Windows names files in UTF-16, so no name or link target holds a byte
    // that is not text. The file system of macOS refuses such a name.
    "TestArtifactDiskPathEncoding/linked_raw_parent": ["win32", "darwin"],
    TestLSPRawPluginSelectionRestartsWithoutEditorEvents: ["win32"],
    "TestLSPRawPluginSelectionRestartsWithoutEditorEvents/workspace-\uFFFD_metadata":
      ["darwin"],
    "TestLSPRawPluginSelectionRestartsWithoutEditorEvents/renamed_raw_workspace_directory":
      ["darwin"],
    "TestLSPRawPluginSelectionRestartsWithoutEditorEvents/same-content_link_retarget":
      ["darwin"],
    "TestLSPRawPluginSelectionRestartsWithoutEditorEvents/source_content": [
      "darwin",
    ],
    "TestLSPRawPluginSelectionRestartsWithoutEditorEvents/source_membership": [
      "darwin",
    ],
    TestReloadFileFingerprintPreservesRawSymlinkTarget: ["win32"],
  },
};
