import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";
import { differingWatchInputs } from "./differingWatchInputs";
import { projectSignals } from "./projectSignals";

const NOTHING: ReadonlySet<string> = new Set();

/**
 * Determine which earlier-delivered modules and restored signals became stale
 * when a new successful generation replaced the previous one.
 *
 * Compares previous and new generation inputs via `differingWatchInputs`,
 * separates inputs already heard from newly learned or untold changes, and
 * filters out modules already owed or acknowledged by another pooled worker.
 *
 * @evidence contracts/common.md#principled-implementation Combines previous and new generation matchers across differing inputs so modules whose dependencies moved or whose graph learned a changed input are owed a rerun.
 * @evidence contracts/common.md#clear-and-simple-design Isolates generation-diff staleness selection from observer wiring and retry scheduling in `openHostWatchBridge`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Throwing matchers fail closed (treating the module as reached) and missing matchers when membership changed widen conservatively to all modules.
 * @evidence contracts/common.md#meaningful-documentation States exact separation of heard, untold, learned, and pooled-acknowledged modules.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure set/matcher selection over caller-supplied native paths and signal tokens.
 * @evidence contracts/performance.md#efficient-algorithms Linear in differing input count and registered module count without re-reading disk inputs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Evaluates each generation transition once on registration.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns transient module and restored-signal arrays and retains nothing.
 */
export function selectStaleBridgeSignals(props: {
  delivery: {
    affected?: TtscProjectRegistration["affected"];
    digest?: string | undefined;
  };
  first: boolean;
  heard: ReadonlySet<string> | undefined;
  inputs: readonly TtscWatchInput[];
  key: string;
  modules: ReadonlyMap<string, { signal: string }>;
  owed: ReadonlyMap<string, number>;
  pooled: boolean;
  previous:
    | {
        affected: TtscProjectRegistration["affected"];
        inputs: readonly TtscWatchInput[];
      }
    | undefined;
  reachedBy: (
    affected: NonNullable<TtscProjectRegistration["affected"]>,
    module: string,
    changed: ReadonlySet<string>,
  ) => boolean;
  select: (
    reaches: (module: string) => boolean,
    restoredReaches: ((module: string) => boolean) | undefined,
    includeUnknownRestored: boolean,
  ) => { modules: string[]; restored: string[] };
  told: TtscProjectRegistration["affected"];
}): { modules: string[]; restored: string[] } {
  const {
    delivery,
    first,
    heard,
    inputs,
    key,
    modules: projectModules,
    owed,
    pooled,
    previous,
    reachedBy,
    select,
    told,
  } = props;
  const differing =
    previous === undefined
      ? undefined
      : differingWatchInputs(previous.inputs, inputs);
  const moved =
    differing?.membership === true &&
    previous?.affected !== undefined &&
    delivery.affected === undefined
      ? undefined
      : (differing?.files ?? NOTHING);
  const matchers = [previous?.affected, delivery.affected].filter(
    (matcher) => matcher !== undefined,
  );
  const reaching =
    (changed: ReadonlySet<string> | undefined) =>
    (other: string): boolean =>
      changed === undefined ||
      (changed.size !== 0 &&
        (matchers.length === 0 ||
          matchers.some((matcher) => reachedBy(matcher, other, changed))));
  let untold: Set<string> | undefined;
  let known: Set<string> | undefined;
  if (moved !== undefined) {
    untold = new Set<string>();
    known = new Set<string>();
    for (const input of moved) {
      if (heard?.has(input)) known.add(input);
      else untold.add(input);
    }
  }
  const reachesUntold = reaching(untold);
  const learned = (other: string): boolean =>
    known !== undefined &&
    known.size !== 0 &&
    delivery.affected !== undefined &&
    reachedBy(delivery.affected, other, known) &&
    (told === undefined || !reachedBy(told, other, known));
  const stale = select(
    reaching(moved),
    first && heard !== undefined && moved?.size !== 0
      ? (other) => reachesUntold(other) || learned(other)
      : undefined,
    untold?.size !== 0,
  );
  const stands = (signal: string): boolean =>
    pooled &&
    delivery.digest !== undefined &&
    projectSignals.acknowledged(signal, delivery.digest);
  const modules = stale.modules.filter(
    (other) =>
      other !== key &&
      !owed.has(other) &&
      !stands(projectModules.get(other)!.signal),
  );
  const restored = stale.restored.filter((signal) => !stands(signal));
  return { modules, restored };
}
