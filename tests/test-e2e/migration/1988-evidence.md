# Evidence assertion inventory

Source baseline `d808a31b9acdf1791549771f4f90dac3b6ff0f52`. Native owners below are Go tests in `packages/evidence/native`; TypeScript unit names are from `test-evidence`. The replacement still needs CI receipts on its host and compiler cells. Keep the corresponding legacy callback wherever this record identifies an unresolved connection.

## Generated consumer

`test_e2e_evidence_batch` invokes `case_evidence_backend_claims_activate_after_generation` on TypeScript 7.0. TypeScript 7.1 explicitly skips this case because typia's native transform requires 7.0. The candidate `evidence.backend` keeps that skip and the complete generated-consumer walk.

| Baseline phase | Independent assertion and surviving owner |
| --- | --- |
| Preparation | Candidate compiler archive digest, separate delivery bytes and installed native package physical store membership stay in `evidence.backend`. |
| Actual Prisma and SDK generation | `evidence.backend` keeps one initial generation of Prisma and SDK, with a second Prisma generation after the schema probe changes its authored inputs. |
| Disabled API and backend owners | Each actual command exits 0 before its staged claims activate. `evidence.backend` retains both commands. |
| `schema-models` | After adding a model and enabling the claim, the real consumer must report nonempty obligations rather than empty matching; any required documents are exactly the delivered population. Kept in `evidence.backend`. |
| `dto-types` | A newly delivered API type reaches the enabled claim. The real failing command and named delivered targets remain in `evidence.backend`. |
| `dto-properties` | The generated type's property reaches the enabled claim with its distinct selector. The real failing command and delivery checks remain in `evidence.backend`. |
| `api-operations` | Authored controller hosts activate the reference; the actual failing command must reach the named graph targets. Kept in `evidence.backend`. |
| `backend-tests` | Actual generated package accessors remain reachable through package resolution without citations. The diagnostic must demand every published accessor. Kept in `evidence.backend`. |
| Cleanup | Unknown readers retain borrowed archive and workspace inputs. Successful closure releases the verified physical workspace. Kept in `evidence.backend`. |

The five legacy activation phases invoke `build:prisma` after each change, in addition to the initial generation. The candidate calls it only after the initial preparation and the changed schema. The DTO, controller and test phases change Evidence configuration or TypeScript inputs, which neither Prisma generator reads. Compiler arguments and activation diagnostics stay in the real generated workspace.

## Linked consumer transitions

`scenarios_batch` calls `test_e2e_evidence`. Its four transition scenes share one linked consumer. The static `consumerCases` and watch populations below have independent preparation and verdicts in the legacy suite.

| Legacy scene | Assertions and candidate owner |
| --- | --- |
| `case_evidence_graph_severity_controls_exit_status` | Undefined levels inherit, warning exits 0, explicit reference error fails, off reference is silent, off claim suppresses a missing population and restoring inheritance fails. `TestGraphSeverityInheritsAndOverrides` and `TestGraphSeverityOffOmitsInputs` own direct severity/disable policy. `evidence.consumer` verifies real inherited `undefined`, rendered warning with status 0 and rendered error with status 2. Keep the legacy one-shot CLI exit case until the watch and joined launcher results are confirmed equivalent for the exit assertion. |
| `case_evidence_graph_refreshes_changed_sources` | Initial 0, stale Alpha and missing Beta after a Markdown-only edit, 0 after correction, stale namespace property and missing renamed class method after the source edit, and final 0. `TestGraphRefreshesRenamedClaimTargets` owns all four diagnostics and all three clean states. `evidence.consumer` retains real watched transitions. |
| `case_evidence_file_links_resolve_from_markdown_and_typescript` | Both carrier kinds resolve ancestor function, class/property and namespace links. Renamed member fails and names both carrier files. `TestFileLinksRefreshBothHostKinds` covers both carriers, stale external member, exact owed new member and recovery. `TestFileLinksResolvePublicDeclarations` and `TestFileLinksForwardNamespaceExports` cover the other accessor kinds; keep the typed/noUnusedLocals composition until the separate compiler/packaging lane proves its live transport. |
| `case_evidence_graph_refreshes_a_document_edit_in_a_resident_graph_session` | Initial heading and changed name at one stable address; real joined close. The same scene remains in `evidence.consumer`. `TestGraphNodesPublishWhatACitationCanName` owns direct projection. |

## Fixed consumer rows

`case_evidence_consumer_batch_accepts_complete_graphs` invokes `ConsumerBatch` for the rows below. Its default compiler family uses a resident native session plus positive and negative CLI controls. Composed JSX and README `noUnusedLocals` require their own actual compiler options. `evidence.consumer` covers the typed positive check, real rendered findings, and the exact HTTP query. Keep the old family-specific assembly, registration/digest/context receipts and any status or diagnostic that the named direct owner does not demonstrate.

| Row in `consumerCases.ts` | Assertion and direct owner or retained connection |
| --- | --- |
| `canonical-options-rejected` | Strict flags and checklist reject the authored negative hosts. `TestReferencePolicyCombinesStrictFlagsForPositiveAndExcludedHosts` and `TestChecklistKeepsLiteralConsumerPositiveAndNegativeContrasts`. |
| `swagger-outside` | Ancestor schema normalizes and its operation is covered. `TestOutOfProjectSwaggerDocumentsAreAcceptedAndWatched` and `evidence.consumer`. |
| `central-exclusion-carriers` | Independent claim/reference exclusions cover their own obligations. `TestGraphKeepsExclusionCarriersClaimLocal` and `TestGraphAcceptsFileLevelPrismaExclusionCarrier`. |
| `invalid-central-exclusion-carriers` | Wrong TS declaration/carrier, Prisma ownership and discarded comment each report their actual cause. `TestGraphRejectsPrivateTypeScriptExclusionCarriers` and `TestGraphRejectsInvalidFileLevelPrismaCarrierTags`. |
| `overlapping-prisma-claims` | Type/property claims with shared files discharge only each eligible host's obligations. Retain native parser-backed consumer until an equivalent direct receipt. |
| `swagger-file` | Local YAML normalizes through the packaged bridge, canonical operation citation passes. `TestSwaggerOperationMaterializesCanonicalTarget`; `evidence.consumer` retains native bridge and local JSON, while exact installed YAML case stays legacy. |
| `typed-config` | Public graph and base reference typing retains strict/cardinality and separate checklist. `test_evidence_config_preserves_public_rule_types` plus strict and checklist native owners above. |
| `selected-hosts-active` | Selected TS callable, Markdown heading and Prisma model activate with scoped diagnostic counts. Keep the legacy multi-kind native callback until identical counting is proven. |
| `prisma-graph` | Schema model, fields and relations are acknowledged in both directions. `TestPrismaMaterializesModelColumnAndRelationUnits`; retain native Prisma transport in the backend. |
| `class-units` | An uncited section stays owed, covered class and field stay clear. `TestEvidenceSemanticGraphReportsAnUncitedClass` and `TestTypeScriptMaterializesClassContracts`. |
| `composed-graph` | TS and Markdown claims with a reference array pass and JSX compiler options survive. Keep the original JSX compiler family for the former consumer receipt. |
| `prisma-carrier-confined` | Valid carrier remains eligible and silent. `TestGraphAcceptsFileLevelPrismaExclusionCarrier`. |
| `prisma-carrier-misplaced` | Refused placement names the authored carrier and does not cover its target. `TestGraphRejectsInvalidFileLevelPrismaCarrierTags`; retain exact rooted repair text when it differs. |
| `prisma-members` | Acknowledging some schema members leaves other members owed. `TestPrismaMaterializesSchemaMembers`; retain original named negative row pending an exact counterpart. |
| `swagger-directory` | Directory is an invalid locator with shape rather than missing-path diagnostic. `test_evidence_swagger_loader_preserves_url_scheme_and_local_source_boundaries` covers directory rejection; exact native category remains legacy. |
| `prisma-line-comment` | A discarded comment fails and names the rejected form. `TestPrismaReportsDiscardedCommentAndFileLevelEvidence`. |
| `prisma-dangling` | Nonexistent model target is unresolved. Preserve actual original native diagnostic until equivalent direct row is proven. |
| `swagger-invalid` | Unsupported OpenAPI reports source and normalization category without empty success. Source API and `TestSwaggerReportsARejectionThatCarriesNoReason` cover failures; the original exact unsupported-version diagnostic remains legacy. |
| `readme-cite` | Inline namespace link succeeds with a citation-only import under `noUnusedLocals`. `TestGraphResolvesInlineLinkThroughNamespaceImport`; original compiler family retains citation-only import ownership. |
| `readme-configure` | Opening README config with all four declared rules passes. Candidate typed config and native individual rules cover components; keep original composition pending receipt. |
| `readme-markdown-citation` | Markdown-to-Markdown file citation discharges its reference. `TestChecklistAnswersFromAMarkdownClaim` covers the graph path; keep the precise README case pending its direct counterpart. |
| `package-population` | Unimported operation is owed and repair lists both allowed acknowledgements. `TestGraphMaterializesPackageSymbolsNothingImports`; the original repair text remains legacy. |
| `package-population-complete` | Same-leaf operations remain distinct by full accessor. `evidence.backend` requires every generated accessor; keep the exact paired-leaf contrast until a direct case demonstrates it. |
| `singular-config-included` | An included config reports anonymous default rather than filename mismatch. `TestSingularReportsAnonymousDefaultDeclarations`; actual config membership stays legacy. |
| `singular-declarations` | `.d.ts` avoids the native singular verdict. Keep the consumer assertion pending exact direct coverage. |
| `heading-annotations` | Heading-form citation, review and exclusion work and tagged headings never become owed units. Direct Markdown annotation and review tests complement the original combined callback. |
| `heading-annotations-reported` | Targetless, example-only and unreadable heading annotations fail with different repairs. `TestMarkdownUnsupportedAnnotationHeadingsAreReported` and `TestHeadingAnnotationsInUnreadableCommentsAreReported`; keep original exact combined transport proof. |
| HTTP baseline | Actual fetch of `/openapi.json?revision=1`, exact requests recorded after close, and complete native response. Same server fixture in `evidence.consumer`. |

`case_evidence_file_rules_share_one_consumer_check` verifies the file-rule phases and typed config rows. Default resident call identity, one original response per row, and shared `extends` membership are separate assertions. The expected outcomes live in `prepareFileRuleBatch.ts` and `graphTypingConfigurations.ts`.

| Row | Candidate owner |
| --- | --- |
| `documented_narrows_to_selected_symbols` | `TestEvidenceSemanticDocumentedNarrowsToSelectedSymbols`. |
| `documented_reports_empty_block` | `TestEvidenceSemanticDocumentedReportsEmptyBlock`. |
| `singular_typing_rejects_options` | `test_evidence_config_preserves_public_rule_types` requires its actual compiler error. |
| `review_typing_rejects_options` | `test_evidence_config_preserves_public_rule_types` requires its separate compiler error. |
| graph accepts exclusions anywhere without carriers | `TestEvidenceSemanticGraphAcceptsExclusionsAnywhereWithoutCarriers`. |
| graph cites a constructor parameter property | `TestTypeScriptMaterializesParameterProperties`. |
| graph cites an interface callable | `TestEvidenceSemanticGraphMaterializesAllCallableForms`. |
| graph confines exclusions to declared carriers | `TestEvidenceSemanticGraphConfinesExclusionsToDeclaredCarriers`. |
| graph derives no host finding from an empty population | `TestEvidenceSemanticGraphDerivesNoHostFindingFromAnEmptyPopulation`. |
| graph ignores an empty rooted TypeScript claim | `TestEvidenceSemanticGraphIgnoresAnEmptyRootedTypeScriptClaim`. |
| graph keeps claims independent | `TestClaimsCannotPoolPartialCoverage`. |
| graph names an unresolvable TypeScript root | `TestEvidenceSemanticGraphReportsAnUnreadablePopulationRoot` covers the root diagnostic family; preserve the original exact TypeScript-root row. |
| graph refuses code evidence to a document | `TestFileLinksReportResolutionCauses` owns rejected file targets; preserve the particular type-mismatch row. |
| graph reports an exclusion outside its carrier | `TestEvidenceSemanticGraphReportsAnExclusionOutsideItsCarrier`. |
| graph reports an uncited class | `TestEvidenceSemanticGraphReportsAnUncitedClass`. |
| graph reports an unreadable population root | `TestEvidenceSemanticGraphReportsAnUnreadablePopulationRoot`. |
| graph reports an unselected exclusion carrier | `TestEvidenceSemanticGraphReportsAnUnselectedExclusionCarrier`. |
| graph reports declaration failures | `TestEvidenceSemanticGraphReportsDeclarationFailures`. |
| graph reports non-participating exclusion | `TestEvidenceSemanticGraphReportsNonParticipatingExclusion`. |

## Watch callbacks

`case_evidence_positive_watch_consumers_share_one_watcher` awaits `PositiveWatchBatch.run` and all its authored callbacks. The watcher verifies native ready/rebuild/idle/close, named failure isolation and reset before the next phase. Keep legacy differences without exact survivors, including config refresh or same-process loader revocation.

| Authored phase | Mutation and candidate ownership |
| --- | --- |
| `positive-swagger-generated` / `generatedSwagger` | Initially missing file and parent fail; creating real Swagger input succeeds and current diagnostics follow. `TestOutOfProjectSwaggerDocumentsAreAcceptedAndWatched` covers topology; keep the original missing-parent watch transition. |
| `positive-markdown-life` / `markdownLife` | Empty physical glob, first heading adds an obligation, same file disappears, missing-set diagnostics return. `TestMarkdownCaptureRefreshesAfterConsumption` covers direct withdrawal and reuse; keep first creation and deletion through the live backend. |
| `positive-documented-config` / `documentedConfig` | Invalid config changes to valid with distinct completed cycles, source also converges; keep the real typed configuration reload proof. |
| `positive-review-expiry` / `reviewExpiry` | An accepted content-digest review becomes stale after content changes. `TestRequireReviewExpiresOnCitedContent` covers direct fingerprints; keep actual live notification. |
| `positive-alpha` / `markdown` | A queued config write requires its own completion before the baseline. Unrelated edit stays quiet. Markdown rename produces old-target and new-claim output using the same native PID/load count. Candidate retains Markdown-only PID/load and current finding; keep queued and quiet controls in legacy. |
| `positive-alpha` / `cold` | Compare resident finding multiplicity against a separate cold check in the same directory. Keep the original differential oracle. |
| `positive-swagger` / `swaggerRefresh` | Rename local Swagger operation, require old and new findings, then restore. `evidence.consumer` witnesses actual ancestor Swagger refresh and repair. Keep the original local-only path until both topology paths are verified. |
| `positive-outside` / `outside` | `evidence.consumer` edits a physically external Markdown glob and an external Swagger exact file through one watcher. Each edit fails with the stale target and each restore clears the finding. |
| `positive-code-link` / `codeLink` | External member/file edits produce distinct TS evidence errors; direct `TestFileLinksRefreshBothHostKinds` separates old and new member; keep real deletion and native Windows lane. |
| `positive-staged` / `staged` | First disabled Staged claim stays quiet, activation makes `missing-docs` current while separate Live claim remains authored. `TestGraphStagedUnlockChain` and `TestDisabledClaimSkipsLoadingAndPreservesSiblingIndex`; keep actual config transition. |
| `positive-cache` / `caches` Prisma | Private loader physically absent, unchanged Program edit remains green, changed Prisma needs its loader, original bytes restore cached result. Existing Prisma cache and bridge tests complement the same-process legacy witness. |
| `positive-cache` / `caches` Swagger | Same absent loader, unchanged hit, changed bytes require actual Swagger normalizer. `TestSwaggerReusesAnUnchangedDocumentWithoutSpawning` and `TestSwaggerDoesNotReuseASameLengthReplacement`; keep actual two-loader ownership contrast through cutover. |

`test_plugin_corpus_watch_rebuilds_for_declared_markdown_and_swagger_inputs` in the fallback native-plugin tree keeps launch transport and change registration for the declared inputs. The generic watch/native workers own any removal. `evidence.consumer` measures the real plugin's independent notice rather than replacing a generic plugin witness.

The scene exports `case_evidence_bridge_preserves_observed_json_transport`, `case_evidence_cold_prisma_population_controls_native_failure`, `case_evidence_scaffold_hosts_activate_their_own_reference_failures` and `case_evidence_transport_profiles_share_explicit_preparation` have no executable caller in the baseline runner. Record this as a reachability gap instead of treating these exports as baseline coverage. The package tests and generated consumer retain only the assertions cited above.

## Rehearsal evidence

The Dec 3 Windows baseline recorded 312,647 ms for the backend batch and 336,357 ms for the Evidence fallback callback. The candidate shares exact compiler archives with the installed suite. Source ownership alone cannot establish candidate duration, pack/cache counts or native Program totals. Read the paired CI phase and process receipts before retiring any legacy registration.

Read `evidence.backend` as generated workspace preparation and activation. Within `evidence.consumer`, the trace reports linked-consumer preparation, watch, resident publication and cleanup separately. A local Windows watch probe still invoked `fsutil.exe` more than six minutes after watch startup. That observation establishes repeated case-policy work, but neither its total count nor the paired CI duration.

The focused Windows consumer passed in 340,849 ms after the shared launcher build settled. The run covered both ancestor edits, the exact Swagger HTTP query, resident document publication and cleanup. An earlier watch run failed before issuing an HTTP request. Its nested compiler diagnostic was unavailable. A separate one-shot check passed with the same authored fixtures. These local results do not provide a paired CI timing.
