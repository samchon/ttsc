# Metro assertion transfer

Baseline `d808a31b9` registers `test_e2e_metro_batch` in the ten-entry E2E runner. Its Windows batch took 762,798 ms on [Dec 3](https://github.com/samchon/ttsc/actions/runs/47128692386/job/144332092160). That total combines Metro with compiler, native plugin, descriptor, Go tool and Turbopack duties. The 13 dormant files formerly under `src/features/metro/scenes` had no caller on that revision and have been removed post-cutover; their assertions describe useful controls whose live owners are recorded below, but carried no baseline timing or execution credit.

## Active registrations

Line numbers refer to [`test_e2e_metro_batch.ts`](../src/features/test_e2e_metro_batch.ts). Its deduplicated resident pool runs as `metro.workspace-corpus` on Linux arm64 (`compiler.loader-command-lifetimes` and `compiler.native-claim-recovery` own the two retired upfront entries). The boundaries below identify which claims moved and which independent observations remain in `metro.workspace-corpus`.

### Entry, preparation and native plugin lifecycle

The legacy entry collects three verdicts after each settles. The transport and claim callbacks also run under `compiler.loader-command-lifetimes` and `compiler.native-claim-recovery`. Keep their timings separate from the main pool.

Lines 206–836 start one tracked observation and session workspace. They preserve identical source and cache selection for equivalent inputs, separate caches and binaries for changed inputs, descriptor/cache identity and refusal, pruned input controls, actual built transforms and managed cleanup. The native owner is [#1983](https://github.com/samchon/ttsc/issues/1983). The compile log is read before the first transform and is an independent Program counter. Opaque setup and unused cache directories cannot substitute for the actual native result.

Lines 837–1155 distinguish observed and unobserved factory provenance, failed module initialization, isolated loading, precise getter lookup and absence, collected loader outputs, lookup artifact deletion and valid re-evaluation. The runtime probing branch contrasts a native hooked resolver with the fallback owned descriptor resolver. The selected descriptor reuse assertions remain required under both. This is native descriptor/runtime coverage in [#1983](https://github.com/samchon/ttsc/issues/1983).

Lines 1156–1646 compare CJS and ESM package lookup through outer, nearer, scoped and sibling locations. They preserve lexical alias and physical identity controls, exact banner config input, nested relative config resolution and absence of ttsc-internal reads from descriptor inputs. These native descriptor selections stay with [#1983](https://github.com/samchon/ttsc/issues/1983). The real banner output remains a utility/adapter connection under [#1989](https://github.com/samchon/ttsc/issues/1989).

Lines 1647–2102 keep native replacement links, Go module resolution and watch interest callbacks coupled to actual source selection. The publication barrier must precede metadata and build, and preserve all exact structural and external watch paths through repair. Real file-to-directory refusal, conflicting package scope, and a missing Go tool each retain their failure and cleanup classification. Keep the original verdict until the native and watch owners exercise these independent observations. [#1983](https://github.com/samchon/ttsc/issues/1983) · [#1984](https://github.com/samchon/ttsc/issues/1984)

Lines 2103–3715 use a deliberately scripted executable for cache identity, capture, exact Go argv/environment forwarding, warm admission, live/dead/stale lock and cleanup decisions. Actual official Go commands independently interpret copied workspace module order and quoted/bare comment-prefix `use` paths. The selected launcher race prevents all three publications before the stable control repairs. Unsupported or missing executables retain their actual process fields, and POSIX executable-mode checks require a mode-capable host. Keep distinct SDK and Go parsing/protocol witnesses in [#1983](https://github.com/samchon/ttsc/issues/1983).

Lines 3716–4313 invoke `mappedResolutionWitnessCorpus`, resolve actual installed capability candidates and native toolchain/flags, and retain source edits, pruned writes, corrupt package fallback, exact launcher status and missing dependency diagnostics. The moving-input proof covers restored-byte and symlink-retarget races before output publication. Native loader and compiler owners retain these boundaries. The mapping corpus is also tracked under [#1985](https://github.com/samchon/ttsc/issues/1985). The final explicit build requires a native banner and source-pipeline transform over authored bytes.

### Shared resident and final Metro lifetimes

Lines 4314–4499 capture selected bytes and root comparison policy before mutation. The two residents share the fixture, native sources and explicit session location while retaining distinct request modes. `observeGraphProof` preserves the actual outside-walk proof refusal, two ApplyProgram observations and served output under [#1987](https://github.com/samchon/ttsc/issues/1987). `observePluginLockGraph` preserves the real acquire/inspect/reclaim/release operations under [#1983](https://github.com/samchon/ttsc/issues/1983). `observeDescriptors` retains the complete failure and typed/JS/JSON selection table, negative ambient-state control, and physical and absent runtime inputs. The lint portions belong to [#1989](https://github.com/samchon/ttsc/issues/1989).

Lines 4500–4939 establish the joint Metro/Turbopack boundary. Exactly one additional ApplyProgram admits the shared first generation after earlier preparations. Metro uses the returned CJS transformer, retaining filename, options, plugins, actual banner and transformed value, original location and unchanged excluded source. Turbopack's development callback retains one completion, no errors, actual output, source coordinates, dependencies and no added registrations. The canonical record binds physical root, case policy, completeness, present and absent candidates and exact dependency hashes. `metro.worker-session-records` preserves Metro CJS wiring, separate workers, shared compile, literal native output and excluded source. Joint native adapter admission and source-map/control receipts remain distinct under [#1985](https://github.com/samchon/ttsc/issues/1985).

Lines 4940–5582 retain the joint workers through relevant declaration, candidate, config, source and membership changes. They assert work-free reuse, changed generation identity, actual independent dependency records, exact failure delivery and recovery, disk source superseding stale caller bytes, and three excluded output changes keeping the same admitted record. Captured, rejected and reused generations carry different warning ownership. The candidate's external edit and repair exercise Metro's real delivery. They do not establish the adapter record populations, worker envelope/map or real thrown TypeScript diagnostics in these epochs. Keep these controls in the active joint owner.

Lines 5583–5788 join both residents, compare joined stderr, restore authored bytes and verify equivalent selected membership before reusing installation. Native descriptor and lint markers belong to attested operations. A failed close or uncertain restoration blocks reassignment of inputs. Keep these distinct failure and cleanup outcomes when reducing the joint fixture.

Lines 5790–6368 start the final real Metro worker with an implicit solution and distinct native compiler cwd. Five configured reporters and the automatic marker preserve ordering, absolute and relative spellings, duplicates and aliases. The worker must emit the offline future marker, retain excluded-source pass-through and reject a genuine type error. One accepted generation publishes after at most the allowed missing-alias retry. The actual lint dependency outside the walk reaches the directory evidence of the published result, compared with independent raw directory bytes. A Metro worker keeps no module input in its snapshot, so membership changes and immutable baselines belong to the units. Direct owners include `test_project_view_follows_solution_references`, `test_native_predicates_survive_snapshot_compaction` and `test_cache_key_tracks_compacted_worker_inputs`. The actual compiler-cwd, native producer predicate and installed reporter handoff still run in this legacy phase.

Lines 6369–6674 run two sequential worker lifetimes against one sibling project. `metro.compiler-project-roots` preserves the default backend cwd and absolute source/map key, and the explicit ancestor cwd and relative source/map key. A third worker discovers the source's referenced project after an offline edit, using a separate compiler cwd. The workers publish distinct identities and join before fixture cleanup. The focused Windows boundary passed in 175 seconds; hosted timing and receipts are pending.

## Scene dispositions

Every `case_metro_*` name below denotes a dormant file removed from `src/features/metro/scenes` post-cutover. Direct test names resolve under [`test-metro/src/features`](../../test-metro/src/features). `metro.worker-session-records` resolves to [`test_e2e_metro_worker_session`](../src/boundaries/test_e2e_metro_worker_session.ts).

### `case_metro_cache_key_changes_when_a_recorded_external_input_changes`

Separate external bytes must yield FIRST then SECOND, and unchanged bytes must retain a reusable key. `metro.worker-session-records` covers real output and a static key that neither the workers nor an external edit moves. `test_cache_key_tracks_compacted_worker_inputs` checks the exact union and suppresses statically proved source entries. The dormant fixture also expected exact package/config fallback names and tree kind. `test_recorder_guards_implicit_dependency_transitions` owns discovery predicates and `test_snapshot_compacts_plugin_trees_and_linked_inputs` owns the tree codec. Metro workers record no module input, which `test_snapshot_records_only_the_projects_its_key_reads` decides, so no producer-to-recorder population remains to check.

### `case_metro_cache_key_changes_when_a_recorded_plugin_source_changes`

The recorded source remains a tree after compaction. A pruned `node_modules` edit must retain its source proof and a selected `main.go` edit must move it. `test_snapshot_compacts_plugin_trees_and_linked_inputs` covers the two source-state outcomes and exact persisted tree kind without two Go builds. The active source/descriptor phases still own admission of fresh native binaries after real source changes.

### `case_metro_cache_key_changes_when_the_plugin_build_environment_changes`

Fixed GOFLAGS retains the key and a changed value rekeys. `test_cache_key_tracks_compacted_worker_inputs` supplies both environments to the real fingerprint. `test_snapshot_compacts_plugin_trees_and_linked_inputs` separately checks durable tree kind. New loader-selected Go binary and SDK identity are active native boundary obligations.

### `case_metro_cache_key_changes_when_the_tsconfig_changes`

The selected config and target participate in the static project key. ES2022 and ES2021 key differently under fixed external inputs. `test_cache_key_tracks_compacted_worker_inputs` checks this policy directly. The dormant scene's literal config worker path is not required when the static baseline already proves its bytes. `test_recorder_guards_implicit_dependency_transitions` checks conditional retention of config candidates.

### `case_metro_cache_key_rekeys_a_dependent_transform_when_its_input_file_changes`

An unchanged epoch reuses a stable key. An edit changes both the key and delivery from FIRST to SECOND. The direct project-source edit now stays out of the static key in `test_cache_key_ignores_project_source_content_changes`; result evidence invalidates affected modules. `metro.worker-session-records` supplies the actual upstream delivery after an edit of a sibling dependency, under an unmoved static key.

### `case_metro_prepare_snapshot_compacts_worker_files_into_the_main_snapshot`

The live lock cannot replace main or delete its worker document. A completed native child PID and ESRCH permit retirement of its exact owner token. The discovering run keeps a nonce and the later run compacts under the original clean epoch. `test_prepare_snapshot_preserves_live_ownership_and_retires_a_dead_owner` and `test_cache_key_tracks_compacted_worker_inputs` own these obligations.

### `case_metro_snapshot_reader_keeps_inputs_across_concurrent_compaction`

Trusted reads retain all completed inputs across a real concurrent compactor. The callback, exact nonce, final input population and every deterministic interleave of the reads with a compaction belong to `test_snapshot_reader_keeps_inputs_across_concurrent_compaction`. Keep the actual filesystem process proof in the existing unit harness.

### `case_metro_transformer_passes_files_outside_the_project_through`

Upstream receives unchanged source, and the selected outside config and missing nearer config taint the old key. Inclusion edits rekey under unchanged source bytes. `metro.worker-session-records` proves a genuine upstream handoff and exact unchanged bytes for an explicitly excluded file. `test_recorder_guards_implicit_dependency_transitions` and `test_metro_asks_the_adapters_policy` exercise outside config and candidate retention. The active final Metro phases retain actual implicit project and cwd distinctions.

### `case_metro_transformer_propagates_genuine_compile_errors`

The dormant generic producer's invalid stimulus must surface its `goUpper` failure. `metro.worker-session-records` uses a real missing native helper failure and repair. The final active Metro worker additionally asserts genuine TypeScript diagnostic identity and remains a required real boundary.

### `case_metro_transformer_records_implicit_dependency_guards_in_the_worker_snapshot`

First discovery retains missing and out-of-walk inputs, omits statically proved source and rotates the tainted epoch. An unchanged complete proof retains a stable key. `test_cache_key_tracks_compacted_worker_inputs` and `test_recorder_guards_implicit_dependency_transitions` exercise those states of the full mode, which no Metro worker uses.

### `case_metro_transformer_records_linked_inputs_in_the_worker_snapshot`

The durable record keeps the lexical declaration path distinct from the physical target, beside an actual plugin tree observation. `test_snapshot_compacts_plugin_trees_and_linked_inputs` proves the exact pending and compacted paths over a real junction or symlink. The active final phase retains the real alias evidence supplied by the native producer.

### `case_metro_transformer_records_volatile_declarations_in_the_worker_snapshot`

Volatile declarations persist in the worker and prohibit reuse of the full fingerprint, and per-result evidence keeps the volatile result out of the cache stores. `test_clean_transform_clears_a_volatile_snapshot`, `test_cache_reuses_unaffected_modules_across_restarts` and the shared unplugin volatility tests own recorder policy and recovery. The dormant adapter callback supplies no live baseline verdict.

### `case_metro_transformer_workers_share_one_compile_per_session`

Two separate Node workers receive a shared config/session, each gets the native transform, and the native counter advances once. `metro.worker-session-records` owns this actual connection. It also exercises a new relevant state through one further worker with failure and recovery. The joint Metro/Turbopack carrier in the active legacy batch uses different adapter modes and remains independent.

## Rehearsal measurements

The candidate logs its three worker lifetimes, successful native compile count, initial join time and edit/repair time. The legacy batch exposes the existing process traces and its combined timer. Compare work and elapsed time from matched CI runs. The 762,798 ms baseline cannot serve as the cost of Metro alone. Separately attribute startup/protocol, waiting, native SDK/build, descriptor, and resident Program intervals before removing any active phase.

## Assertions still executed by the legacy Metro workers

- Native completeness, candidate and alias proof populations.
- Combined candidate, descriptor and broader root membership transitions.
- Native rejected-publication ownership and warning counts across replay.
- Reporter order and native alias learning during implicit solution selection.
- Raw directory evidence of an external lint dependency in the published result.

The candidate keeps the original Metro worker sharing and repair. Two additional resident Node processes reuse the original loader-pool transport and one small TypeScript project. They verify the shared native generation, independent Metro AST and Turbopack map coordinates, one record dependency, repeated type failure and repaired delivery. The legacy rows above retain larger native input populations and the native-only predicate and alias histories.

The same pair catches a declaration edit after the Turbopack loader returns and before redelivery. Two complete signal records carry the previous proof, then redelivery through both workers publishes a fresh proof with one additional native compilation. The delivered source stays byte-for-byte identical and the acknowledged record stays quiet for five seconds. The complete focused Metro and Turbopack boundary passed on Windows. An expanded hosted receipt is pending.

Unchanged delivery and a write to the excluded TypeScript file must keep the original record and native count. The persisted declaration and banner proofs must match hashes of the authored bytes.

After declaration redelivery, a new project directory changes the membership digest and adds its file proof. Both adapters must preserve their output while sharing one new Program. A separate banner configuration edit changes both outputs and the config proof. The current membership must survive that second change, which also admits exactly one Program.

One focused Windows run passed both Metro phases. Its local cold wall time was 350,629 ms. The original three-worker phase took 94,738 ms and recorded three successful producer invocations. This run supplies no matched CI timing.

The expanded Windows case passed both phases in 375,146 ms. The added directory and edited banner each admitted one Program across both residents.

The first Windows worker probe observed three producer runs for two cold deliveries. A bare reported path outside the project lacks the evidence to publish after a first read. The candidate now asks the native fixture to report the content and physical path with its dependency edge. The assertion still requires one successful generation and forbids a second cold compile.
