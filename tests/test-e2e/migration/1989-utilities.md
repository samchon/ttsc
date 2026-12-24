# Lint, utility and WASM assertion ownership

The installed utility callbacks use one packed compiler root. Their lint, banner, paths and strip descriptors use the maintained workspace packages. The candidate measures installed CLI dispatch and native registration with workspace plugin producers.

## Direct tests

- `TestCommandBuildGatesEmitAfterMixedDiagnostics` uses the lint command owner. It checks one source-ordered lint/type/lint stream, no output on error, and actual output when only the warning remains.
- `TestCheckServeReusesProgramAndMatchesColdCycles` tests real Program counts.
  - An unchanged check keeps the same diagnostics, one load and zero updates.
  - An external-only change adds no load or update after two source edits.
- `test_lint_config_evaluation_follows_bases_and_contributors` checks relative extends resolution, contributor ordering and invalid extends controls.
- `test_lint_descriptor_observes_config_discovery_candidates` checks resolved config inputs and negative candidates without a native plugin build.
- `TestResolveConfigFilePathUsesTsconfigDirectory` checks the explicit configuration anchor. `TestLoadRuleConfigResolvesLinearExtendsChain` checks Go's rule-loading inheritance.
- `TestFormatFixtureCorpus` checks the maintained input and expected bytes. `TestFormatPrettierConformance` compares each rule with the recorded output of Prettier 3.8.3. `TestFormatBlockPropagatesPrettierOptionsToRule` checks format normalization.
- `TestCommandFormatLaysOutStatementsAndBodies` requires two clean runs with the same bytes for #1993, in its cases of calls that share a declaration line. Separate declaration lines still reflow.
- `TestCommandFormatSkipsUnusedProjectChecks` requires zero project-rule callbacks and a stable settled mtime. `TestCommandFormatRechecksProjectStateForCustomRules` requires one callback for a rejected string import, three for two valid rewrites and convergence, and one once settled.
- The wrapper discovery units verify cwd fallback and wrapper precedence in Go. `test_lint_descriptor_tracks_wrapper_config_appearance_and_recovery` checks the TypeScript descriptor's negative inputs before creation, rejection of a competing wrapper config, and both recoveries under one context.
- `TestConfigCachePortableDependencyPolicies` checks evaluator counts for an unchanged disk hit, imported content changes and a bounded unstable input. `TestConfigCacheDoesNotMemoizeFailedEvaluation` checks error propagation and reuse after repair.
- `test_wasm_release_build_arguments_match_metadata` checks each linker input against the package manifest and Git before compilation.

## Candidate boundaries

- `utility/lint-transport` compares cold and warm ordered strict diagnostics.
  - A native disk hit must avoid the Node probe, extractor, loader and Go build.
  - An imported marker change refreshes the YYY finding during the fix.
  - A settled format keeps file bytes and mtime and reuses the config cache.
  - An imported semicolon option edit refreshes the config and written output.
  - The changed options retain the plugin binary when `--emit --outDir custom` overrides `noEmit`.
  - A clean check starts no standalone checker. After a broken config it starts one and reports the unbuilt reference.
- `utility/lint-config-transport` runs the original raw payload and scope checks.
  - Typed and CJS outcomes retain their exact exit status and diagnostics.
  - Dependency capture retains native names and cache refusal after A-B-A.
  - External wrappers contrast cwd fallback with wrapper precedence.
  - The resident requests retain the failed module and repaired graph.
- `utility/lint-descriptor-isolation` runs the isolated `ttsx` config evaluator channel boundary and external discovery / CJS directory-retarget checks.
- `utility/lint-write-commands` retains the six exact writes and format controls.
  - The same format command supplies the raw typed format-only payload.
  - Snapshots require unchanged files outside the selected write inputs.
- `utility/paths-raw-host` retains the marker and rewritten import.
- `utility/paths-checked-types` builds lint, paths and a transform that asks the checker for an aliased type, with and without `--noCheck false`, and requires equal files (#2911). It reuses the binaries of `utility/lint-transport` and `utility/paths-raw-host`.
- `utility/linked-emit` reuses the original mixed plugin case. It checks the cold build announcements for lint and its three linked transform contributors, composed JavaScript and declaration effects, source map versions and the executed `hello:ok` value.
- `utility/banner-package` keeps the installed dependency's banner config selection, cached JavaScript source ownership and exact runtime response.
- `utility/wasm-release` boots the built Go/WASM artifact once. It checks the runtime API against the package version, Git revision and date, and records the effective OS and architecture returned by the WASM API.

## Legacy distinctions during rehearsal

| Legacy fallback | Surviving assertion owner |
| --- | --- |
| `plugin_corpus_auto_discovered_ttsc_lint_fails_when_no_config_file_exists` | `TestLoadRuleConfigRejectsMissingDiscoveredConfig` requires the two config names and explicit `configFile` remedy. `TestLoadRuleConfigMissingConfigErrorNamesSearchOrigins` checks the wrapper and cwd origins. `TestCommandCheckFailsWithoutADiscoveredConfig` returns status 2 for the discovered entry, and `utility/lint-transport` shows the launcher returning a lint config failure's status. |
| `plugin_corpus_auto_discovered_lint_prefer_const_tracks_lexical_bindings` | `TestPreferConstPreservesMigratedLexicalFixture` runs both authored files and checks all four diagnostics and the unknown-rule warning. `utility/lint-transport` checks package discovery and native diagnostic delivery. |
| `plugin_corpus_ttsc_lint_fix_rewrites_source_before_final_check` | `TestCommandFixAppliesNativeAutofixes` checks the exact original edits and the absent JS output. `utility/lint-write-commands` retains write transport and complete-file comparisons. |
| `plugin_corpus_ttsc_lint_applies_forwarded_strict_flag` | The packed `utility/lint-transport` sets `strict: false`, forwards `--strict` and requires exactly one ordered TS18047. |
| `plugin_corpus_ttsc_lint_no_emit_skips_redundant_tsgo_check` | The clean packed check requires zero standalone `tsc --noEmit` attempts. The broken-config control requires one attempt. |
| `plugin_corpus_ttsc_lint_failure_does_not_duplicate_typescript_diagnostics` | The packed strict cases require one TS18047 and no standalone check. The broken config requires TS6305 from the unbuilt reference. Its exact ordered population of lint and TypeScript diagnostics owns their combination. |
| `plugin_corpus_ttsc_lint_option_changes_reuse_the_source_plugin_binary_cache` | The packed case observes the cold build, changes imported options, and checks `custom/index.js`, absent `dist/index.js` and zero build attempts, starts and compile admissions. Plugin options are no input of `computeCacheKey`, so the one-entry cache directory follows from zero compile admissions. |
| `plugin_corpus_ttsc_lint_format_subcommand_rewrites_source` | `TestFormatFixtureCorpus` checks quote and semicolon normalization. `test_native_check_arguments_gate_threading_without_name_shortcuts` owns the argument. `utility/lint-write-commands` checks actual publication. |
| `plugin_corpus_ttsc_lint_checks_the_owning_workspace_project` | `TestCheckDelegatesLinkedWorkspaceLint` covers ordinary, hidden, escaped, external-store, transitive-junction, declaration-only and cycle-to-caller workspace ownership decisions; `watch-workspace-projects` owns the real launcher delegation boundary. |

- The lint scenes listed in `legacy-unregistered.txt` never ran and are removed with their helpers and fixtures. An executed test owns each claim.
  - `nativeLintConfigCorpus` runs external wrapper fallback, wrapper precedence, contributor options, the A-B-A loader and typed/CJS configuration graphs.
  - `test_lint_config_evaluation_follows_bases_and_contributors` rejects an empty `extends`. `TestLoadRuleConfigPreservesJSONPatternPrecedence` keeps pattern order.
  - `test_lint_config_scratch_stays_outside_the_users_project` requires the physical path of a temporary directory reached through a link.
  - `TestCommandCheckReportsImportedSiblingWorkspaceSource` reports an imported source outside the tsconfig selection. `TestCommandBuildGatesEmitAfterMixedDiagnostics` owns the mixed order.
  - The `lsp_format_buffer_*` Go units own the live buffer. The compiler migration records the LSP transport owners.
- `compiler.transform-host-failure` (`test_ttsc_transform_host_failure_reports_its_own_program_once`) retains the real transform producer failure boundary on Linux arm64 beside `test_plugin_failure_recheck_follows_the_transform_host_report`. The compiler migration owns that assertion.
- Esbuild's banner and source-map coordinates remain with the adapter case. The banner dependency case keeps the distinct runtime package owner.

The raw config and write cases borrow the same packed SDK and Go objects as the other utility checks. Fixture roots keep actual typed and CJS cache keys distinct. Both new transports use the installed 7.1 compiler on the Linux x64 cell. Candidate CI receipts remain required for legacy removal.

A focused Windows setup check resolved both wrapper configs to their copied source files and found the resident inputs. The combined loader and resident requests still require execution in the installed Linux cell.

The standalone banner and WASM files were unregistered on the baseline. Their candidate callbacks require observed results. Compare native builds and Program observations on the matched CI runs. Record absent observations as unknown.

The local Windows packed consumer passed lint transport and linked emit. Its banner probe rejected a changed `ttsc/shim/checker/go.mod` witness while another pnpm installation used the shared store. The single-install banner verdict belongs to the Linux x64 TypeScript 7.1 cell.

A separate Windows run passed the original six lint, fix and format requests from one SDK installed by pnpm 10.6.4. The cold request recorded a plugin build. The unchanged check and settled format recorded native disk hits with zero evaluator or build attempts and starts. Both imported option edits refreshed the output. The setup took 66.2 seconds and the commands, including the cold build, took 202.8 seconds. Linux x64 TypeScript 7.1 job `144880284318` also returned `utility/lint-transport`, `utility/lint-config-transport` and `utility/lint-write-commands`.

A focused Windows installation of the pinned 7.1 compiler passed all nine requests. The clean and fallback checks retained their exact process counts, the fallback reported TS6305, and emit published to the requested directory without a plugin rebuild. Hosted receipts for these additions are pending.
