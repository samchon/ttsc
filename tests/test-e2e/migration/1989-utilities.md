# Lint, utility and WASM assertion ownership

The installed utility callbacks use one packed compiler root. Their lint, banner, paths and strip descriptors use the maintained workspace packages. The candidate measures installed CLI dispatch and native registration with workspace plugin producers.

## Direct tests

- `TestCommandBuildGatesEmitAfterMixedDiagnostics` uses the lint command owner. It checks one source-ordered lint/type/lint stream, no output on error, and actual output when only the warning remains.
- `test_lint_config_descriptor_extractor_inherits_contributors` checks relative extends resolution, contributor ordering and invalid extends controls.
- `test_lint_descriptor_observes_config_discovery_candidates` checks resolved config inputs and negative candidates without a native plugin build.
- `TestResolveConfigFilePathUsesTsconfigDirectory` checks the explicit configuration anchor. `TestLoadRuleConfigResolvesLinearExtendsChain` checks Go's rule-loading inheritance.
- `TestFormatFixtureCorpus` checks the maintained input and expected bytes. `TestFormatPrettierConformance` supplies the separate Prettier comparison. `TestFormatBlockPropagatesPrettierOptionsToRule` checks format normalization.
- `test_wasm_release_build_arguments_match_metadata` checks each linker input against the package manifest and Git before compilation.

## Candidate boundaries

- `utility/lint-transport` checks a real contributor and a builtin finding, forwarded strict TS18047, and the unchanged input after check. An imported typed option changes the contributor finding from XXX to YYY. The actual fix and format commands check exact bytes and warm binary reuse.
- `utility/linked-emit` reuses the original mixed plugin case. It checks the cold build announcements for lint and its three linked transform contributors, composed JavaScript and declaration effects, source map versions and the executed `hello:ok` value.
- `utility/banner-package` keeps the installed dependency's banner config selection, cached JavaScript source ownership and exact runtime response.
- `utility/wasm-release` boots the built Go/WASM artifact once. It checks the runtime API against the package version, Git revision and date, and records the effective OS and architecture returned by the WASM API.

## Legacy distinctions during rehearsal

- `nativeLintConfigCorpus` retains raw evaluator replies, typed and CJS transports, unnormalized output, config edit restoration, external discovery and launcher/compiler API parity. The compact check exercises the typed evaluator and imported option once per observed change.
- `test_lint_write_commands_share_one_consumer` retains the exact six builtin, contributor and generic grammar writes, canonical and semicolon-free format outputs, untouched-file snapshots and raw typed format-only reply.
- The historical config scenes listed in `legacy-unregistered.txt` are source references. `nativeLintConfigCorpus` runs external wrapper fallback, wrapper precedence and typed/CJS configuration graphs. Direct Go tests own the portable config decisions.
- The historical live-buffer scene is unregistered. The compiler migration records the currently executed and installed LSP transport owners.
- `test_ttsc_transform_host_failure_reports_its_own_program_once` retains the transform producer failure. The compiler migration owns that assertion.
- `test_ttsc_utility_plugins_paths_side_loads_into_driver_host` retains the separate raw-host paths protocol. `utility/linked-emit` checks the linked host composition through its installed launcher.
- Esbuild's banner and source-map coordinates remain with the adapter case. The banner dependency case keeps the distinct runtime package owner.

The standalone banner and WASM files were unregistered on the baseline. Their candidate callbacks require observed results. Compare native builds and Program observations on the matched CI runs. Record absent observations as unknown.

The local Windows packed consumer passed lint transport and linked emit. Its banner probe rejected a changed `ttsc/shim/checker/go.mod` witness while another pnpm installation used the shared store. The single-install banner verdict belongs to the Linux x64 TypeScript 7.1 cell.
