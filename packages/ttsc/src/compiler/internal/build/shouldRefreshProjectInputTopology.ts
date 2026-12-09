import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import type { ResidentCheckWatchChange } from "./ResidentCheckWatchChange";

/**
 * Decide whether a warm watch cycle must re-query native check plugins for
 * their declared project-input topology.
 *
 * A project-input publisher (`ProjectInputRule.ProjectInputs`) declares static
 * configuration and rule-input topology before any TypeScript Program is
 * loaded; it never reads ordinary Program source files. Config files, config
 * directories, response files and plugin sources already trigger a full reload
 * (`change.reload === true`) before this predicate is reached. On a warm cycle
 * whose only reported transitions are ordinary Program source edits (`changed`
 * non-empty, `external` empty, `invalidate` and `reload` unset), re-spawning
 * every `project-inputs` sidecar and re-publishing to the topology worker
 * repeats identical work on every save.
 *
 * When any declared project input changed (`external` non-empty), Program
 * membership was invalidated (`invalidate === true`), no baseline has been
 * captured yet, or the cycle has no classified source changes (such as an
 * unknown wakeup), this predicate returns `true` so topology updates cannot be
 * missed. A change of only a delegated workspace project moved nothing the
 * root's rules read, so it returns `false`.
 *
 * @param props.plugins Loaded native plugins for the retained execution.
 * @param props.hasSnapshot Whether an initial project-input snapshot has
 *   already been captured and published for this execution.
 * @param props.change Coalesced watch change for the current cycle.
 * @returns `true` when `discoverNativeProjectInputs` and topology publication
 *   must run before checks.
 * @evidence contracts/common.md#principled-implementation Only check-stage plugins declaring `projectInputs` can contribute topology; pure Program-source edits cannot alter pre-Program rule declarations, while external, invalidating, reload and unclassified transitions still refresh.
 * @evidence contracts/common.md#clear-and-simple-design One pure predicate isolates the refresh decision so `ResidentCheckWatchSession` owns orchestration and unit tests exercise every transition directly.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No plugin name or file extension heuristic bypasses discovery; only the declared capability and the topology's own classified change channels decide.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain why pure source edits cannot move `ProjectInputs` and which transitions still force a refresh.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure inspection of plugin capability metadata and change flags without filesystem or process operations.
 * @evidence contracts/performance.md#efficient-algorithms Linear scan over the small configured plugin list and constant-time flag checks.
 * @evidence contracts/performance.md#reuse-equivalent-work Lets warm source-edit cycles reuse the already published project-input topology without spawning cold native discovery processes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure predicate retaining no state or handles.
 */
export function shouldRefreshProjectInputTopology(props: {
  plugins: readonly ITtscLoadedNativePlugin[];
  hasSnapshot: boolean;
  change: ResidentCheckWatchChange;
}): boolean {
  const hasProjectInputPlugin = props.plugins.some(
    (plugin) =>
      plugin.stage === "check" && plugin.capabilities?.projectInputs === true,
  );
  if (!hasProjectInputPlugin) return false;
  if (!props.hasSnapshot) return true;
  const { change } = props;
  if (change.delegated === true) return false;
  if (change.reload === true || change.invalidate === true) return true;
  if ((change.external?.length ?? 0) > 0) return true;
  if ((change.changed?.length ?? 0) === 0) return true;
  return false;
}
