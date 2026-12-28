# Graph migration #1987

The legacy Graph batch shares a consumer with other domains. The candidate `graph.transport` stages only the Graph source population and uses the verified packed launcher and producer for one MCP session and the viewer. `graph.native-lifetimes` copies the verified native producer and checks the selected compiler line in its actual dump. It uses the packed public Session and line peer for the lifetime controls.

## Active legacy entry

The legacy Graph batch is retired: `graph.transport`, `graph.native-lifetimes`, `graph.capability-worker`, `graph.cold-publisher-lifetimes`, `graph.mapper-permission`, `evidence.consumer` and the direct Graph Go and TypeScript units own every row below. Corpus filenames refer to `src/batch`.

| Source | Observable distinction | Replacement or retained legacy owner |
| --- | --- | --- |
| Capability worker | Caller environment and live freshness | `graph.capability-worker` reuses the original actor under the installed compiler project. The SidecarEnvironment unit owns duplicate and undefined inputs. |
| `case_graph_content_mappers_require_invocation_permission` | Real content mapping with and without permission through CLI, API and MCP. | `graph.mapper-permission` uses the verified 7.1 producer. Direct forwarding stays with `test_graph_entrypoints_forward_explicit_external_code_permission`. |
| `case_ttscgraph_installed_consumers_resolve_their_own_native_binary` | Dump, viewer and loadGraph select the installed producer. Missing installation refuses. An override works. | `graph.native-lifetimes` exercises all three consumers with child-local executable selection. #1990 covers packed producer selection. |
| `case_ttscgraph_launcher_repairs_non_executable_dump_binary` | An actual POSIX launch repairs 0644 permissions and emits an authored declaration. | `graph.native-lifetimes` invokes the original installed-copy case. Windows has no POSIX mode assertion. |
| `case_ttscgraph_resident_projection_matches_fresh_full` | Initial, stable, edited, removed and restored inputs agree with a fresh dump. | `graph.native-lifetimes` invokes the original wire comparison. Direct projection tests cover shard reuse, validation, source authority and structural invalidation. |
| `case_ttscgraph_view_owns_http_server_lifecycle` | Occupied port yields status 1 and one error before preparation. A separate port-zero run serves index, script and graph and joins after explicit stop. | Same scene in `graph.transport`, sharing the test's prepared project with the joined MCP phase. |
| Escape and initial lookup | Invalid config still allows escape with zero starts. Restore config, return authored native fact, then count one producer. | `test_ttscgraph_escape_defers_provider_until_a_real_request` and `graph.transport`. |
| `graphReadonlyCorpus` | Ordered scores, lookup cap, bounded entrypoints, tour audit and exact trace | `test_ttscgraph_selection_keeps_ranked_and_exact_audits_distinct` owns the prepared application cases. `graph.transport` checks exact MCP fields and no duplicate text. |
| `graphDispatchCorpus` | Eleven implementations followed and twelve withheld, with path and open walk controls | The hub-withheld walk unit covers both modes. `graph.transport` runs the original corpus on actual compiler facts. |
| `graphReverseCorpus` | Reverse and impact dispatch roles, external and omission controls | `graph.transport` uses the original corpus on the shared MCP producer. The path-and-walk bounds unit covers direction and depth. |
| `graphMcpCorpus` | Actual branch messages, details and tour anchors | `graph.transport` invokes the original wire assertions. |
| `graphTourInputCorpus` | Authored recursion and terminal/midchain inputs | `graph.transport` runs the real input assertions. Direct tour and value-call tests own the closed-universe behavior and extractor controls. |
| `graphNativeShapeCorpus` | Exact object facts, range and native replacement | `graph.transport` runs the existing outline, flow and refresh assertions in its resident session. |
| `graphRefreshCorpus: source-refresh` | Positive fixture name changes and stale name disappears after source edit | `graph.transport` tests new/stale handles with one producer. Existing Go `TestServeSessionAppliesSourceEditIncrementally` observes the producer mode. |
| `graphRefreshCorpus: tag-only-refresh` | Only changed comment bytes retire the old citation; the replacement answers | `graph.transport` changes only the comment and queries both addresses. Direct citation and native doc-tag units cover matching and extraction. |
| Root membership | A previously absent source enters and leaves the live query population | `graph.transport` checks the created root and its removal. `TestServeShardsPublishCreatedSource` and `TestServeShardsDeleteRemovedSource` cover producer operations. |
| `graphRefreshCorpus: invalid-config-recovery` | A loaded session fails closed after config breaks and serves current facts after repair | `graph.transport` covers both dormant escape and actual error and recovery through the original producer. |
| `graphRefreshCorpus: document-artifact-refresh` | Heading changes with the same address and TypeScript bytes. | Artifact units cover fingerprints. `evidence.consumer` checks publication, the fixed heading address and the original source bytes. |
| `graphEncodedCorpus` | Exact signatures and docs through BOMs, line endings, edits and restore | `graph.transport` stages the raw byte inputs and runs the same observations. `TestServeSourceEncodingKeepsRawIdentityAndDecodedResidentText` owns raw identity. |
| `graphIdentityCorpus` | Aliases and real workspace link removal/recovery preserve physical identity | `graph.transport` uses the original linked package fixture and observations. Native external leaves keep their own producer unit. |
| Inline enum/classes | Qualified string member names and signatures, implicit numbers, duplicate values and class control | `TestEnumMembersCarryTheirNamesOnTheEnumNode`, new `test_ttscgraph_details_preserve_identity_and_cap_fanout` and one authored enum through `graph.transport`. |
| Inline signatures and literal sets | Native function signature excludes its body while preserving a nested parameter type; multiline versus flat union, enum aliases and widened values | `TestDumpSignaturesKeepNestedTypeLiterals`, `TestLiteralsDoNotDependOnDeclarationLineWrapping`, `TestLiteralsResolveThroughAliasIndirection`, `TestLiteralsCoverEnumMembersTheGraphHasNoNodesFor` and `TestLiteralsAreAbsentWhenTheTypeAdmitsMoreThanItCanName`. |
| Inline wide declaration/fan-out | Twenty members and twenty values are whole; incoming relations are bounded | New `test_ttscgraph_details_preserve_identity_and_cap_fanout` exercises production details. |
| Inline abstract and inherited dispatch | Abstract and inherited branches reach their concrete members and terminal calls | `graph.transport` uses the same authored inputs and exact terminal names. |
| Inline shared tags | Actual Unicode and operation addresses, matched tag and full details | `graph.transport` verifies exact matched tags and full ordered details. The citations unit owns ranked coverage limits. |
| Inline docs-only relationships | Full-focus doc hops, neighbors and bounded tag disclosure | `test_ttscgraph_document_links_obey_focus_and_result_schema` owns the direct application cases. `graph.transport` checks the actual compiler-produced documentation link. |
| Inline declaration-body dispatch | Empty versus abstract bodies, duplicate heritage, ambient, overload and path | `graph.transport` drives the authored fixture through actual native declaration facts and verifies each result separately. |
| Inline lookup-address and carrier limits | Prose, number and bare tags stay out of the citation index. Unicode, URL, path and operation match. Same-file address bypasses name cap, an explicit limit reports truncation. | New `test_ttscgraph_citations_preserve_carrier_coverage`. |
| Inline path bounds | Disconnected versus shared junction versus depth bound; exact, long and complete path; self, one hop, externals, cycles, type and dispatch | New `test_ttscgraph_trace_reports_path_and_walk_bounds`. |
| Inline walk omission | Self identity, ambiguous endpoints, forward/reverse/impact, excluded edges, actual cross/back edges, exact/exceeded node and hop caps | New `test_ttscgraph_trace_reports_path_and_walk_bounds`. |
| Cold publisher | MCP EOF and public abort during active Go, no late publication, warm recovery | `graph.cold-publisher-lifetimes` uses the same actors with one minimal 7.0 lint/Evidence consumer and separate cold source caches. |
| Installed producer scene | Both 7.0/7.1 version and dump outputs come from the corresponding packed producers | `packaging.graph-producers` runs `case_installed_graph_runs_the_producer_of_each_typescript_line` with installed identity. |
| Installed line-peer scene | Real child exit and inherited pipe authority, including late delivery and platform distinctions | `graph.native-lifetimes` invokes the same process case through the packed Graph client's adapter. |
| `MetroResidentBoundary.observeGraphProof` | Actual Graph outside-input recapture, error and recovered native result across two Programs | Metro #1986 owns the legacy hybrid adapter. The Graph-only candidate makes no equivalent outside-input claim. |

The rows named `Inline` were authored in `identityBoundary.ts`. It lost its last caller in this migration, and #3707 removed it with the inputs that only it used.

## Unregistered scene files

These files have no caller in the baseline runner. Their assertions require an explicit disposition before further removal.

| Scene under `src/features/graph/scenes` | Disposition |
| --- | --- |
| `case_ttscgraph_artifacts_watch_a_project_that_publishes_none` | `graph.native-lifetimes` invokes the live no-publisher case. |
| `case_ttscgraph_dump_keeps_node_modules_as_external_leaves` | `graphIdentityCorpus` and existing native external boundary unit preserve actual external projection and omission. |
| `case_ttscgraph_dump_resolves_pnpm_workspace_edges` | `graphIdentityCorpus` retains actual links and matching call/type/heritage facts; it does not assert pnpm install behavior. |
| `case_ttscgraph_dump_resolves_tsconfig_path_aliases` | Native alias call/type witnesses retained in `graphIdentityCorpus`. |
| `case_ttscgraph_dump_survives_unresolved_workspace_import` | Unresolved shared import outcomes and alias absence remain in `graphIdentityCorpus` through link removal. |
| `case_ttscgraph_installed_decoders_validate_wire_shapes` | `graph.native-lifetimes` invokes it against the built decoders: the generated guards refuse each wrong field. `test_ttscgraph_wire_decoders_reject_malformed_contracts` holds syntax, version order and the viewer mapping in source, where the unit loader supplies an authored guard. |
| `case_ttscgraph_installed_launcher_preserves_argument_boundary` | `graph.native-lifetimes` invokes the real installed-copy argv controls. |
| `case_ttscgraph_mcp_client_joins_actual_transport_lifetimes` | Retired. It asserts only the test client, and no product code runs in it. The active line-peer boundary owns actual child and pipe settlement. `test_ttscgraph_line_peer_owns_its_program_to_the_end` ends the product's transport in each way, also with a descendant on its streams. |
| `case_ttscgraph_member_relations_follow_checker_dispatch` | `TestMemberRelationEdgesPreserveCheckerBoundaries` and `TestRunDumpEmitsOnlyCheckerVerifiedMemberRelations` refuse the invalid pair in the native facts. `test_ttscgraph_trace_dispatches_to_what_runs` requires the trace to follow the relation and not the equal name. `graph.transport` traces accepted pairs through MCP. |
| `case_ttscgraph_resident_adapter_owns_real_native_lifetime` | `graph.native-lifetimes` invokes the original cancellation, recovery and close case. |

## Rehearsal evidence

The unit verdict checks two stable requests with zero content reads and one source edit with one read. A write during the read requires a second observation and a retry of the newer bytes. The packed transport requires zero native starts on escape and one through source, configuration, encoding and link changes. The capability and cold publication actors report their own lifetimes. Packed multi-target and cold publisher timing still require hosted observations. Compare actual producer counts and timings before removing the legacy batch.

The three focused Graph units passed on Windows. They cover ranked and exact requests, documentation relationships and the eleven/twelve implementation boundary. The new installed Graph, capability and cold publisher cases await hosted execution.

The Linux 7.1 rehearsal traced the in-process loader probing the inherited checkout compiler at 7.0. The fixture only installed the 7.1 producer. The same override reproduced the missing-binary diagnostic on Windows. Both versions of the Windows setup, with and without the inherited override, passed after the loader joined the CLI's child environment. The installed loader now requires the native error for `invalid.json`, and the missing installation still reports the resolution error.
