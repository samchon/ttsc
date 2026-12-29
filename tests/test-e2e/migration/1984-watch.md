# Watch migration (#1984)

Legacy paths below are relative to `tests/test-e2e/src/features/` unless under `batch/`. Candidate IDs are registered in `src/batch/watchBoundaries.ts`. The `test-ttsc` source units use authored compiler membership and recorded subscriptions. All legacy entries remain executable during rehearsal.

## Compiler topology

The legacy `ttsc/watch` scenarios below became direct units under `test-ttsc/src/features/watch/`, which own every topology decision. `watch-compiler-topology` owns their native connection: it runs each layout against actual compiler listings and OS notifications in one observer, so the legacy entries that repeated it one layout at a time were removed.

### Output and compiler membership

Authoritative inputs and products. The direct units retain [declaration collisions](../../test-ttsc/src/features/watch/test_watch_topology_keeps_a_declaration_that_is_also_an_output.ts), [`.mjs` and `.cjs` source/product twins](../../test-ttsc/src/features/watch/test_watch_topology_tells_module_scripts_from_their_outputs.ts), [JSON and JavaScript products above the root](../../test-ttsc/src/features/watch/test_watch_topology_passes_over_the_copy_of_a_json_member.ts), and [removed `outFile` versus real output](../../test-ttsc/src/features/watch/test_watch_topology_writes_no_bundle_for_a_removed_out_file.ts). They retain [launcher/compiler cwd distinctions](../../test-ttsc/src/features/watch/test_watch_topology_resolves_each_output_option_from_its_own_directory.ts), [diagnostic recovery products](../../test-ttsc/src/features/watch/test_watch_topology_passes_over_the_outputs_of_a_source_outside_its_root.ts) and [adjacent data](../../test-ttsc/src/features/watch/test_watch_topology_hears_data_in_an_output_directory_that_holds_a_source.ts). Two declared files of the last unit preserve first and last admission at the public topology. [`test_project_input_compiler_output_overlap_is_reused`](../../test-ttsc/src/features/watch/test_project_input_compiler_output_overlap_is_reused.ts) owns the legacy 1,000-path containment bound: it requires exactly one scan of the 1,000 inputs for mixed and product-only outputs, which is stricter than the legacy limit of 5,000 checks. The native compiler topology receipt connects authored policies to actual listings and writes. The direct units join pending topology work after each authored event.

[Output contains the project](../../test-ttsc/src/features/watch/test_watch_topology_keeps_compiler_inputs_when_outdir_contains_project.ts). The direct unit preserves root, ancestor, source-overlap, proper output and no-emit profiles, the admitted source edit, and quiet projected JavaScript. Declared data inside output territory retains its independent watch. `watch-compiler-topology` covers these profiles with one mutable project and one observer actor.

[Case-distinct source data](../../test-ttsc/src/features/watch/test_watch_topology_preserves_case_sensitive_project_inputs.ts) and [differently cased products](../../test-ttsc/src/features/watch/test_watch_topology_keeps_case_sensitive_inputs_outside_case_distinct_outputs.ts). The two direct units preserve named exact/glob roots and distinguish case-sensitive directories and declaration/build-info names. `watch-compiler-topology` uses actual native case admission, including `fsutil` on Windows. An unavailable case-sensitive volume provides no sensitive-native verdict. Windows installed path-case cases separately establish candidate SDK behavior.

### References, aliases and recovery

[Referenced external inputs](../../test-ttsc/src/features/watch/test_watch_topology_tracks_external_inputs_across_project_references.ts). The direct unit preserves the quiet build-info path, a same-directory JSON glob insertion and a previously missing external exact input. The native topology actor keeps both reference membership and OS delivery in one graph.

[Declared paths and physical registration](../src/features/ttsc/watch/test_watch_topology_registers_physical_watch_paths.ts). The matching source unit records the physical subscription and the incoming event's declared spelling. `watch-directory-alias` delivers the actual event through a directory junction or link. Every boundary cell can create that alias, so a host that cannot fails the case instead of skipping it.

[Reload symlink target and retarget](../../test-ttsc/src/features/watch/test_watch_topology_watches_reload_symlink_targets.ts). The direct unit exercises target and lexical entry observations, target rebinding and stable aliases. The topology actor keeps a real target edit and link retarget with alternate content. A host that cannot create the link cannot prove that native row.

[Config deletion and recovery](../../test-ttsc/src/features/watch/test_watch_topology_reports_deleted_config_and_recreation.ts). The source unit retains deletion with error, recreation, replacement and post-replacement edit, plus missing/unchanged/recovery and retired handle controls. `watch-compiler-topology` retains those native mutations and the failed refresh. Its owned entry proves the observer's actual retirement.

### Ordered producers and startup

- [Response-file output](../src/features/ttsc/watch/case_watch_topology_preserves_response_file_products.ts) remains inside the observer.
- [Compiler topology corpus](../src/batch/nativeCompilerTopologyCorpus.ts) reuses the two existing fixture graphs.
- [Plugin/config notifications](../src/features/ttsc/watch/test_watch_topology_classifies_config_and_plugin_reload_inputs.ts) remain in `watch-plugin-source`. `watch-linked-root` repeats them on macOS for a project named through a link.
- [Startup coalescing](../src/features/ttsc/watch/case_watch_coalesces_changes_during_initial_refresh.ts) remains in `watch-startup-coalescing`.
- [Topology worker](../src/features/ttsc/scenes/case_watch_topology_worker_owns_responsive_ordered_lifetimes.ts) remains in `watch-worker-transport`.

Esbuild's observer retains both response selects, actual emitted bytes, quiet selected product writes, prior output becoming declared data, source edits and config reload. The direct `test_watch_topology_preserves_response_file_output_options` owns the portable output profiles. `test_watch_topology_reads_an_edited_response_file_again`, `test_watch_topology_keeps_the_outputs_of_the_project_a_response_file_selects` and `test_watch_topology_passes_over_the_copy_of_a_positional_build_in_its_project` own the edited response, the selected project and the operand. The new observer callback copies its two original subtrees and does not install the legacy batch workspace. Both response compiler emits remain required.

Esbuild's plugin observer retains config, changed `go.mod`, nested Go source, new directory, and pruned writes in one real subscription. The direct `test_watch_plugin_notifications_report_only_keyed_source_changes` owns quiet unchanged bytes and excluded paths. `test_watch_topology_keeps_plugin_baselines_when_the_selection_narrows` owns plugin baselines and removed registrations.

Startup keeps one launcher and its topology thread. It asserts the added member precedes the watching banner, one build contains both sources and delayed duplicate work is absent. `test_watch_topology_reconciles_compiler_inputs_after_registration` owns swallowed, event-first, deleted-member, failed-refresh and handle-closing decisions. It starts no child.

The worker case keeps normal and deliberately terminated thread lifetimes. It retains cloned project and plugin publications, ordered callbacks, stale/current membership reports, no extra listing, listing/case responsiveness, rejected listing and clone, live recovery, concurrent normal close and one terminal error identity. The direct `test_watch_topology_idle_includes_decisions_queued_by_a_decision` owns queue draining. `test_watch_topology_keeps_an_unmoved_membership_after_a_build` owns zero listings/case probes, one reference relist and fresh selection.

## Resident compiler and rule watch

Esbuild's [nativeWatchCorpus](../src/batch/nativeWatchCorpus.ts) runs one public watch across these stages. The launcher acknowledges idle before the next edit. `watch-resident-inputs` prepares the mutable producer and worktree, then runs the watch and both resident config children on Linux arm64. The exact tracked allocation owns sibling project and cache directories. The link resolves outside the project and both directories survive an uncertain join.

- Cold mixed Go package refuses before resident and Go-only removal recovers.
- JSON creation/removal cold-loads on the same resident PID.
- JSON edit updates the same Program. Markdown edit preserves its counters.
- Duplicate checks use one PID and distinct updates. A single entry replaces it.
- Changed sibling Go source changes diagnostics and PID. `go.mod` reopens it.
- Copied unselected `node_modules` source stays quiet.
- Actual dead resident falls back and reissues one forwarded `TS7006`.
- Watch shutdown joins before producer and consumer fixture restoration.

[Resident config corpus](../src/batch/residentConfigCorpus.ts) preserves helper-only and link-only changed cache inputs, unchanged controls, old/new file sets, counter totals, opt-out and real EOF/exit. The selected legacy esbuild batch also runs two `scriptConfigGraphResident` replies requiring its earlier CLI epochs. This ordered foreign-fixture pair remains in legacy CI until the utility/compiler transfer preserves both requests. The focused watch preparation does not supply those epochs.

The candidate and fallback watch entries preserve the following observations. The old entries run under their boundary or retained owners.

| Legacy owner | Executable owner or remaining observation |
| --- | --- |
| Resident Program | `watch-resident-inputs` requires TS root add/drop, diagnostic withdrawal and two distinct Program reloads in the same resident. |
| [Check and transform](../src/features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_check_watch_keeps_resident_checks_beside_a_transform_plugin.ts) | Stable dual PIDs, pass/fail, no-plugin |
| Removed binary | `watch-resident-inputs` moves the running binary out of its Linux private cache, then requires a restored executable path and the edited source diagnostic from the replacement. |
| Binary use | The same candidate watcher requires the original PID and a refreshed `.last-used` after an edited source is checked. |
| [Changed contributors](../src/features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_check_watch_reloads_changed_lint_config_contributors.ts) | Alpha/beta and retired PID |
| [Markdown/Swagger](../src/features/ttsc/native-plugins/corpus-misc/test_plugin_corpus_watch_rebuilds_for_declared_markdown_and_swagger_inputs.ts) | `watch-declared-documents` retains exact diagnostics, quiet unrelated input, and the retired Go source in one watcher. Direct snapshot validation owns relative and Windows extended paths. Direct topology tests own React Native and preserve output classification. The legacy entry still owns real positional output and path protocol cases. |
| [Project rule lifecycle](../src/features/ttsc/native-plugins/corpus-misc/test_project_rule_lifecycle_surfaces_through_package_discovery_cli_api_and_watch.ts) | `watch-project-rule-lifecycle` runs CLI, API, LSP and watch project-rule transport on Linux arm64 |
| [Emit selection](../src/features/ttsc/native-plugins/corpus-ttsc/test_plugin_corpus_emit_watch_reuses_plugin_selection_until_config_changes.ts) | Stable selection and fresh config |
| Selected Go source and [external Go module](../src/features/ttsc/native-plugins/compiler/test_ttsc_watch_rebuilds_for_a_plugin_module_outside_its_package.ts) | Rebuilt output on owner edit |

`watch-resident-inputs` also owns the real transitions from these fallback entries.

- `plugin_corpus_check_watch_preserves_duplicate_resident_entries` requires two replies from one resident, one initial load and one later update for the changed source.
- `plugin_corpus_check_watch_invalidates_json_input_membership_without_restarting_resident` requires loads on creation and removal, an update for the JSON edit and unchanged counters for Markdown, with the same PID throughout.
- `plugin_corpus_check_watch_fallback_keeps_forwarded_compiler_flags` supplies `--noImplicitAny` with a non-strict project and requires another TS7006 after killing the resident sidecar.

Source `test_resident_check_planning_preserves_duplicate_entry_buffers`, `test_resident_check_entries_are_keyed_by_what_starts_their_process`, `test_resident_check_watch_change_forwards_program_invalidation`, and watch topology membership units own their portable slices. Native PID and rebuild observations come from the boundary.

`TestCheckServeUpdatesEachChangedSourceOnce` sends repeated path and file-URI notifications for two edited files. It also sends an alternate-case URI when the filesystem resolves it to the same file. The unit requires two updates, one initial load and zero additional updates on a subsequent empty request. `TestResidentCacheResolvesChangedSourceAliases` verifies that the editor keeps the warm Program for the same file and rebuilds for a missing path on a case-sensitive filesystem. `TestProjectIdentityMintsDistinctProgramLifecycles` and the project-rule state tests cover distinct lifecycle IDs and request-local failure and state in process.

[Plugin-free incremental state](../src/features/ttsc/native-plugins/corpus-misc/test_ttsc_watch_plugin_free_check_keeps_private_incremental_state.ts) remains `watch-compiler-incremental-state`. Both process-scoped build-info directories, startup and saves, cold check parity, no post-startup listing, and actual cleanup remain. The emitting session installs a compiler, so it also requires one resident host that answers every save from its loaded Program and ends with the watch. This is the representative real compiled project on Windows, macOS and Linux arm64. Two simultaneous sessions are required to observe state isolation.

## Native watcher and IPC

[Broker](../src/features/unplugin/transform/test_watch_broker_hears_what_follows_ready.ts) moves from the Vite batch to `watch-broker` in the candidate. It retains overlapping/recursive admission and removal. Windows keeps all 200 write/drain frontiers. macOS keeps pre-ready suppression, probe-ordered drain and actual root-rename gap. Disconnect, null channel, exit zero, no signal and PID disappearance remain separate from a Node stdio close event. Source broker units retain dropped and unproven drain, registration routing and named/unnamed notifications.

| Linux fallback scenario                 | Candidate ID                     |
| --------------------------------------- | -------------------------------- |
| linux watch helper honest               | `watch-linux-helper`             |
| linux trackers no package tree          | `watch-linux-tracker-roots`      |
| directory observer admitted directories | `watch-linux-shared-directories` |

The helper case retains real writes and drain, overflow message routing, helper exit and missing binary startup. The tracker case retains exact native watch sets, admitted directory creation and the permission control conditional on real read access. The shared directory case retains overlap, last-owner closure and narrow dependency versus subtree admission. Go `internal/watchhelper` tests own its actual kernel protocol and Windows mutation/noise behavior. No injected overflow is evidence of an actual exhausted kernel queue.

Other original unplugin transform watcher cardinality/build-pass and fallback envelope cases retain real generation wiring. The unplugin issue owns their generation policy and adapter callbacks. Watch tracker policy alone cannot prove a complete host skipped acquiring native handles.

## Installed path identity

`packaging.snapshot-merge` and `packaging.directory-case` own the `ttsc/os-boundaries/watch` callbacks across the 7.0 cells. The matching `test-ttsc` source units retain snapshot merge and the case authority of existing and absent directories. The installed cases retain the candidate artifact's merge and path identity, including POSIX aliases, Windows junction/available short and namespaced paths, and scope of case-sensitive directories. A third callback took the OS name for the volume's case behavior. It retired, and `packaging.directory-case` checks its empty and absent directories against the volume itself.

## Verification and unresolved proofs

Candidate native topology and plugin-free watch use the current workspace compiler. `watch-installed-7.1` starts the packed launcher below the verified nightly leaf without checkout executable overrides. It checks the reported nightly version, addition, repair and removal of a compiler input, and joined close.

The Linux arm64 `watch-resident-inputs` actor now adds TypeScript root insertion and deletion to its existing JSON and Markdown sequence. A live executable observation locates that resident's private cache record. Editing source must refresh the aged record without replacing the resident. Removing the executable and editing source must republish the path and start a replacement. Both extra PIDs must be gone after close.

`watch-resident-check-and-transform`, `watch-replace-contributor` and `watch-emit-selection` retain their original executors and distinct cache, status and output assertions. `watch-workspace-projects` adds the watch lane of the one-shot workspace delegation (#1994): each linked package's own lint config and strict compiler options, edits only a package or the workspace manifest sees, and manifest removal and restoration. `watch-native-go-inputs` combines native option/linker failure, external recovery, selected source, sibling package and owning-module edits in one relocated Go producer and watcher.

The installed utility fixture passes the same ScriptGraph state from its actual CLI epochs to the normal raw host. The 7.1 driver retains its failed reply and repaired dependency result. Its project borrows the existing utility lint source and Go object cache.

Linux arm64 job `144880284359` returned `watch-resident-inputs` and the check/transform, contributor replacement, emit selection and Go producer cases. The compact Markdown/Swagger watcher, all original phases of that callback and the three registered path/output units passed on Windows. The compact watcher still needs a hosted receipt. Real positional JSX outputs, project lifecycle cases and platform-specific positive capability evidence remain subject to the original cases.

A local Windows run passed topology, plugin source, directory alias, incremental state and broker in about 295, 8, 1, 16 and 17 seconds. Trace was disabled, so the native compiler, filesystem and shutdown contributions to those times are unknown. The topology actor runs two response emits and the compiler listings required by its profiles. Its native quiet checks still observe actual OS delivery. The topology idle barrier joins decisions only after a callback reaches JavaScript. Compare baseline and candidate launches, listings and rebuild cycles in same-revision CI before retiring the legacy receipts above.
