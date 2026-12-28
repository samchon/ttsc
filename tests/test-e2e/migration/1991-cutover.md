# CI cutover

The `test` workflow replaces the ten legacy batches of the removed `e2e` workflow. The Windows job shares one host build between units and boundaries.

| Runtime cell | Node          | Installed compiler |
| ------------ | ------------- | ------------------ |
| Windows x64  | 24.x          | 7.0                |
| Linux arm64  | Package floor | 7.0                |
| macOS arm64  | Latest stable | 7.0                |
| Linux x64    | 24.x          | Pinned 7.1 nightly |

This table and the 7.0 steps below describe the cutover. The repository has moved to 7.1 since, and every cell installs 7.1.

Go 7.0, Go 7.1, Linux race and TypeScript unit steps keep their own outcomes. `Require migrated unit outcomes` checks the IDs in `unit-transfers.json` against the two `go test -json` streams and the ordinary TypeScript runner's start and return events. A missing invocation, failed test, duplicate call or skip has no coverage. A unit owner that a migration record names leaves the ledger when its test is deleted. Download `unit-observations-*` to inspect the exact owner records.

Each selected TypeScript module must export a callable named after its file. A malformed module fails its run independently of healthy neighbors. Transfer receipts require start followed by success. TypeScript pairs must agree on writer and invocation identity and advance the writer sequence.

The TypeScript unit step has a 30-minute timeout. Following steps verify and upload the unit observations after a step failure, so a stalled unit leaves its last import or invocation in the partial trace. macOS job `144880284375` stopped emitting console results during `test:units`; the console alone does not identify the unfinished operation.

Run `47325771645` completed all candidate jobs. The macOS TypeScript unit step took 424 seconds. Linux x64 passed the installed 7.1 Graph case. This run predates the three added unit receipt requirements.

Boundary case failures leave partial receipts and native traces. `verify boundary receipts` checks every cell against the IDs and skip reasons in `ci-coverage.json`. Each cell must report the same checkout and attempt as the gate. Review ledger changes alongside the assertion transfers they certify. `test_boundary_coverage_ledger_lists_every_named_boundary_id` fails when a migration record cites a boundary ID that no cell plans, so a callback cannot leave together with its ID while a record still names it.

A case with `"lane": "companion"` in `ci-coverage.json` runs in a second process beside the first one. Give a long case this lane when it needs no installed SDK; the lent compiler archives are all it gets from the cell. Each process fails when a case of its lane did not run, and both append to the one receipt file.

## Retained legacy owners

All 91 retained legacy fallback and batch entries from the cutover baseline have been retired to direct package units or promoted into named boundaries across the four CI cells, and the temporary `retainedLegacyBoundaries` fallback dispatcher has been removed.

| Cell            | Retained entries |
| --------------- | ---------------- |
| Windows x64     | None             |
| Linux arm64     | None             |
| macOS arm64     | None             |
| Linux x64 (7.1) | None             |

Each batch keeps its legacy shared workspace. The fallback callbacks run under the private temporary parent the legacy scenarios batch used. The placement follows the legacy cell durations: the Windows job also runs every unit, so the 7.1 cell takes the fallback callbacks and the toolchains they need.

Each retained entry runs on one cell, where the legacy matrix ran it on all four. The legacy Linux x64 job also switched the whole workspace to the 7.1 nightly; the candidate 7.1 cell keeps the workspace on 7.0 and installs 7.1 through the packed SDK. After cutover, a retained entry's branches for the other platforms, and its runs against the 7.1 workspace, have no executed owner. The exception is `test_bun_content_mapper_permissions_and_dependencies`: TypeScript 7.0 has no content mappers, so it ran last on its cell, after the shared workspace reopened on the pinned nightly. The repository is on 7.1 since then, and the case borrows the cell's installed SDK instead. On 2026-12-06 the repository owner accepted this loss instead of a four-cell retained matrix.

The 55 other fallback callbacks run under boundary owners. 26 keep their legacy IDs, and 29 run inside the compiler, watch, unplugin, native, runtime and utility boundaries that call them. The Evidence and LSP batches run through `evidence.backend` and `compiler.lsp.contributors`. `legacy-unregistered.txt` lists the case modules that no legacy entry ran at baseline. The lint and Evidence modules of that list never got an owner that ran them, and they are removed with the helpers only they imported.

## Retiring retained entries

A retained entry leaves the list when units own each decision it makes and a boundary owns the real connection it needs. The entry is then a duplicate, and it is removed with its own scenes and fixtures.

| Entries | Decisions | Connection |
| --- | --- | --- |
| Seven `ttsc/watch` topology layouts | Their same-named `test-ttsc` watch units | `watch-compiler-topology` |
| Five Vite development-server sequences | `test-unplugin` Vite watch and candidate units | `unplugin.vite-serve` |
| Four webpack watch and filesystem-cache contrasts | `test-unplugin` cache and delivery units | `unplugin.webpack-cache` |
| The Turbopack record signal before its baseline | The watch-bridge and cached-delivery units | `metro.worker-session-records` |
| Six resident check-watch sequences | The resident planning and watch-change units | `watch-resident-inputs` |
| Five `@ttsc/lint` check and fix commands | The `linthost` Go command and rule units | `utility/lint-transport` and `utility/lint-write-commands` |
| Five source-plugin cache commands (concurrent cold builds, default placement, `prepare`, a failed Go build beside TS2322, a dead legacy lock) | The `source-plugin` key, lock and placement units | `native-plugin-default-cache-transitions` |
| A relative `--cache-dir` from another directory | `test_build_options_anchor_a_relative_cache_dir_at_the_project_directory` | None needed |
| Package-discovered `@ttsc/lint` with JSON config, and its annotated rule population | `test_plugin_discovery_scans_each_direct_dependency_once` and `TestCommandCheckCorpusReportsEachConfiguredViolation` | `utility/lint-transport` |
| A package-discovered `@ttsc/lint` without a config, lint option changes over one plugin build, and the `format` subcommand | `TestCommandCheckFailsWithoutADiscoveredConfig`, the `source-plugin` key units (plugin options are not a key input) and `TestFormatFixtureCorpus` | `utility/lint-transport` and `utility/lint-write-commands` |
| Four `TtscService` and transform API cases (resident delivery, a linked project root, failed startup, a project-relative `TTSC_NODE_BINARY`) | `TestUtilityServeExitsWhenProjectDoesNotCompile` and `test_resident_transform_requests_preserves_fifo_and_terminal_slots` | `compiler.resident-service` |
| Two empty-root `ttscserver` handshakes, direct and through the launcher without `TTSCSERVER_BINARY` | `TestLSPInitializeMergesPluginCapabilities` | `compiler.lsp.transport`, whose installed launcher resolves the platform server without `TTSCSERVER_BINARY` and exits with code 0 |
| Two package-discovered descriptors with the same relative `transform` spelling | `test_plugin_discovery_identifies_transforms_by_resolved_path` | `utility/lint-transport` discovers and loads an installed package plugin |
| Package artifact collection beside a live Go build lease | `test_go_cache_pruning_respects_object_budgets_and_ownership`, which already ran the same lease and collection | None needed |
| A watched Go plugin through GOENV option and linker failures and a source edit | The plugin build environment and watch-change units | `watch-native-go-inputs`, which already ran the same transitions |
| 32 unplugin transform generation cases (snapshot and ABA races, pooled publication refusals, utility config proofs, path identity, watcher scope, persistent validation budgets) | The `test-unplugin` capture verdict, attempt disposition, shared compile identity, project record and persistent validation units | `unplugin.transform-generation` and `unplugin.shared-compile`, which run the six cases that need a real compile, process or event loop |
| A typed lint config loaded without a ttsx on PATH | `test_lint_config_evaluator_request_and_every_answer`, which finds the launcher beside the config, the project and the descriptor | `utility/lint-config-transport`, whose installed command now names no ttsx and drops every PATH directory holding one |
| The legacy installation wrapper, Evidence consumer wrapper, 41-row consumer provenance control and Go native transformer sidecar duplicate | `test_external_emit_provenance_admits_native_jsx_layouts_without_inventing_owners`, its two adjacent provenance units, `test_evidence_config_preserves_public_rule_types` and the 48 `packages/evidence/native` Go tests | `packaging.install` (and its peer packaging boundaries), `evidence.consumer`, `evidence.backend`, `compiler.scripted-transport`, `test_plugin_corpus_source_plugin_warm_load_proves_inputs_without_go_selection` and `utility/linked-emit` |
| Four promoted compiler and watch boundaries (resolution recorder, transform-host failure recovery, shared compiler Program corpus and project-rule lifecycle) | `test_plugin_failure_recheck_follows_the_transform_host_report`, `TestProjectIdentityMintsDistinctProgramLifecycles` and the compiler/watch units | `compiler.resolution-recorder`, `compiler.transform-host-failure`, `compiler.shared-program` and `watch-project-rule-lifecycle` on Linux arm64 |
| Nine unplugin adapter, precompilation and envelope scenarios (Bun hooks/registration/runtime, Turbopack failure/pass-through, explicit precompilation gates, unproven plugin source preparation and the real-native envelope corpus) | `test_build_cache_leases_follow_compiler_and_session_ownership`, `test_bun_register_preloads_the_runtime_transform_plugin`, `test_bun_registration_locks_detached_pending_options`, `test_failed_module_source_throws_literal_diagnostics`, `test_plugin_preparation_reuses_only_qualified_source_witnesses` and the precompilation units | `unplugin.bun-lifecycle`, `unplugin.turbopack-loader`, `unplugin.precompile-preparation` and `unplugin.envelope-corpus` |
| Five legacy batches (`graph`, `vite`, `esbuild`, `webpack`, `bun`) plus deduplicated promotion of the runtime/Metro workspace corpora and nightly Bun content mappers | `test_string_corpus_preserves_utf16_values`, `test_vite_compiler_watch_preserves_race_and_fallback_lifetimes`, `test_incomplete_local_generations_share_only_an_explicit_pass` and the Graph/unplugin/watch units | `graph.transport`, `graph.native-lifetimes`, `graph.capability-worker`, `graph.cold-publisher-lifetimes`, `graph.mapper-permission`, `unplugin.vite-compiler-watch`, `unplugin.bun-content-mappers`, `runtime.workspace-corpus`, `metro.workspace-corpus` and the existing Vite/esbuild/webpack/Bun/utility/watch boundaries |
| Linked workspace-project lint delegation (`plugin_corpus_ttsc_lint_checks_the_owning_workspace_project`) | `TestCheckDelegatesLinkedWorkspaceLint` (including `transitive-junction`, `declaration-only` and `cycle-to-caller`) | `watch-workspace-projects` |
| 26 duplicate `ttsx-runtime` fallback entries plus promotion of the remaining 37 `ttsx-runtime`, native-plugin and lint-descriptor boundaries (and rescue of the two previously unexecuted canonical-profile boundaries: ESM specifiers and forwarded `rootDir`) | `test_runtime_owner_index_preserves_claims_and_conservative_cleanup`, `test_runtime_owner_observations_preserve_cleanup_policy`, `test_runtime_isolated_emit_preserves_argument_policy`, `test_owned_project_source_preserves_fallback_order_and_identity`, `test_runtime_cleanup_pins_a_retargeted_run_index`, `test_parse_ttsx_cli_preserves_preload_order_program_arguments_and_early_rejections`, `test_commonjs_import_facade_preserves_own_exports_and_getter_outcomes`, `test_runtime_clean_handler_preserves_unknown_runs_and_removes_explicit_cache`, `test_runtime_cache_placement_preserves_empty_boundaries_and_invocation_anchor`, `test_runtime_cache_handler_preserves_an_empty_nested_installation` and `test_cache_paths_dispatch_preserves_schema_and_reported_roots` | `runtime.installed`, `runtime.frontdoors`, `runtime.maps`, `runtime.cache-retarget`, `runtime.source-cache`, `runtime.project-ownership`, `runtime.workspace-corpus`, `runtime.commonjs-profiles`, `runtime.esm-specifiers`, `runtime.owner-lifecycle`, `runtime.native-plugins`, `runtime.decorators`, `runtime.frontdoor-options`, `runtime.project-references`, `runtime.excluded-and-generated`, `runtime.module-and-symlinks`, `compiler.external-response-provenance` and `utility/lint-descriptor-isolation` |
| Final two `ttsx-runtime` fallback entries (failed-project build memoization and `TTSC_CACHE_DIR` runtime cache relocation) plus POSIX denied-traversal dependency cache reacquisition, removing `retainedLegacyBoundaries` | `test_failed_project_build_memoizes_empty_project_once_per_process`, `test_cache_paths_dispatch_preserves_schema_and_reported_roots` (`TTSC_CACHE_DIR` case) and `test_dependency_cache_reacquires_when_cached_root_loses_traversal` | `runtime.project-ownership`, `runtime.installed` and `runtime.owner-lifecycle` |

The retired PATH case could not fail in CI: the test runner puts `node_modules/.bin`, which holds a `ttsx`, on PATH. The boundary now removes it.

## Boundaries whose decision a unit also holds

The unit suites must stop every defect as if this package did not exist (#2350). On 2026-12-23 each remaining case was compared with the units by reading. The rows below were in no record before. A boundary here proves only the connection, and its unit fails first when the decision is wrong.

| Boundary | Unit |
| --- | --- |
| Executable bit of the compiler and of the graph's program | `test_native_programs_are_made_executable_before_they_start` |
| Graph program of an installation, and the HTTP view | `test_ttscgraph_binary_resolves_from_the_graph_installation` and `test_ttscgraph_view_serves_until_it_is_interrupted` |
| Graph child and publisher lifetimes | `test_ttscgraph_line_peer_owns_its_program_to_the_end` and `test_graph_cold_public_actor_owns_completion_and_shutdown` |
| Permission of content mappers, and graph arguments | `test_graph_entrypoints_forward_explicit_external_code_permission` and `test_ttscgraph_launcher_rejects_malformed_arguments` |
| Missing Go, and a missing export condition | `test_plugin_load_names_every_source_before_a_build_can_fail` and `test_plugin_export_targets_preserve_selection_and_rejection` |
| Check host over a sibling source without `rootDir` | `test_plugin_free_build_arguments_preserve_configured_emit_and_final_guards` |
| Owner of each module a program loads, linked packages and Node's own errors | `test_ttsx_programs_run_only_what_their_projects_compiled` |
| Process broker at a low descriptor limit | `test_low_descriptor_broker_passes_every_result_through` |
| Case-only imports | `test_compiler_case_policy_follows_the_swapped_spelling_of_its_cache` |
| Output paths from a Windows short cwd | `test_prepare_builds_what_clean_removes_and_neither_goes_further` |

`test_testproject_exit_*` check the test helper itself. Real exit listeners, OS events, native signals and shells have no unit form.

## Timing

Head `731117ee7` ran both populations to success on their first attempts: [build](https://github.com/samchon/ttsc/actions/runs/47618954193), [legacy E2E](https://github.com/samchon/ttsc/actions/runs/47618954205) and [test](https://github.com/samchon/ttsc/actions/runs/47618954170). From the first workflow creation, the legacy verdict took 6,153 seconds and the candidate verdict 2,965 seconds, a 51.8% reduction. Runner time fell from 409 to 216 minutes.

| Cell | Legacy runner | Candidate setup | Candidate test | Candidate runner |
| --- | --- | --- | --- | --- |
| Windows x64 | 6,151 s | 1,655 s | 1,261 s | 2,922 s |
| Linux arm64 | 3,486 s | 174 s | 1,575 s | 1,754 s |
| macOS arm64 | 4,756 s | 353 s | 714 s | 1,077 s |
| Linux x64 (7.1) | 4,220 s | 649 s | 2,293 s | 2,947 s |

The Windows test job and the 7.1 boundaries end within a minute of each other, so shortening only one of them does not move the verdict. The 7.1 cell spends 9 minutes on the host build and 27 minutes on its retained entries.

The next head's `test` run passed; its legacy run was cancelled when the repository owner stopped the paired sampling on 2026-12-06 and directed the cutover instead of five normal pairs and a cold pair. The comparison script left with the legacy workflow; the commit before the cutover keeps it and its sampling procedure.

## Regression controls

The following Windows controls ran against `e446b2be0`. Each unmodified owner passed. The changes were confined to a Go build overlay or a Node module load in a local test process.

| Control | Isolated change | Observed failure |
| --- | --- | --- |
| `test_runtime_executable_identity_preserves_cross_command_authority` | Read the executable on a matching digest-cache hit. | The returned hash came from the file instead of the recorded digest. |
| `TestCheckServeUpdatesEachChangedSourceOnce` | Reject resolved changed inputs and reload the resident Program. | Diagnostics still cleared. Telemetry showed two Program loads and zero updates. |
| `packaging.compiler-outputs` | Resolve the compiler from the installed SDK root for every project. | The nightly leaf selected the root's TypeScript 7.0.2 manifest instead of its 7.1 alias. |

The staged Evidence unit rejected a local Go overlay that allowed a host to cite zero units. The migration gate rejected a copied Windows trace with the Graph decoder return event omitted and passed after the event was restored.

Two local runner controls exposed existing false verdicts. A selected empty or noncallable module produced no registration error, and the misnamed module ran its unrelated callback. The transfer gate accepted reversed Go and TypeScript event sequences while still rejecting a detached result.

## Removal and backout

- Verify all assertion owners and permitted skips against the migration inventory.
- Give each portable assertion an executed unit owner in its package's runner.
- Require operation counts and failure/recovery controls for the cache, format, compiler and watch contracts where identical output can hide repeated work.
- Prove that cache, watch and installed-target regressions fail the candidate.
- Measure the first-party PR elapsed time against the legacy workflow on a matched head.
- Recheck master rulesets and branch protection for `e2e` check contexts.
- Remove the old workflow and its owned callers, setup and unused fixtures.
- Remove the cold marker evaluation with the comparison.
- Preserve the `experimental/nestia` E2E command and typia compatibility.
- Record the removal commit and verify an ordinary PR run after cutover.

If the ordinary PR loses a required verdict, revert the removal commit and run the restored matrix. Record the exact failing case and its owner before retrying cutover.
