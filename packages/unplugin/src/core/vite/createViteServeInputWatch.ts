import path from "node:path";

import type { InputObserverOperations } from "../observer/InputObserverOperations";
import { createInputObserver } from "../observer/createInputObserver";
import { hostDeclaresPolling } from "../transform/tracker/hostDeclaresPolling";
import type { TtscTransformHooks } from "../transform/watch/TtscTransformHooks";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";
import type { ViteDevServerLike } from "./ViteDevServerLike";
import type { ViteServeInputWatch } from "./ViteServeInputWatch";
import { invalidateImporters } from "./invalidateImporters";
import { reloadImporters } from "./reloadImporters";

/**
 * The Vite dev server's observer of compiler inputs, shared by all served
 * modules.
 *
 * Vite resolves transform-context `addWatchFile` as a runtime import, including
 * type-only `.server` files and non-module plugin assets, so compiler inputs
 * never go through it (samchon/ttsc#1368). Each importer registers them with
 * the adapter's own observer instead (`createInputObserver`), `node_modules`
 * included. A reload verdict requests importer-node propagation through Vite
 * (`reloadImporters`, samchon/ttsc#1393); Vite decides HMR acceptance and
 * client effects. A remaining membership invalidation verdict only invalidates
 * graph nodes (`invalidateImporters`, samchon/ttsc#1419), without proving that
 * the actual root set changed or requesting an HMR update.
 *
 * Each compiler generation can share one set of recorded inputs. Changed input
 * spellings are matched against the joined importers' dependency selections.
 * Each importer independently registers routing and membership, and the last
 * one to leave releases the generation registration. A new generation takes over
 * the importers whose inputs it recorded unchanged, so a server keeps the
 * generations of its last edits and not one per module ever edited
 * (samchon/ttsc#2651).
 *
 * A watching server opens the observer on its root before compilation begins. A
 * watcherless server (`server.watch: null`) registers no notification inputs
 * and releases any preceding server's observer. A server told to poll registers
 * inputs for the observer's per-tick bounded poll (samchon/ttsc#1395).
 *
 * @param operations Native watch seams, replaceable for tests.
 * @evidence contracts/common.md#principled-implementation
 *   Compiler-only inputs belong to the shared observer, while verdicts route to
 *   Vite's importer lookup. Reload verdicts request HMR propagation and
 *   remaining membership verdicts attempt invalidation without inventing
 *   runtime imports; absent or failed host APIs can limit those effects.
 * @evidence contracts/common.md#clear-and-simple-design
 *   The wrapper owns server association and verdict routing; input observation,
 *   graph lookup and reload transport remain dedicated operations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Real host polling capabilities select observation; compiler assets are not
 *   attached to Vite's runtime graph merely to compensate for watcher omissions.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain graph ownership, membership behavior and polling;
 *   returned interface docs and separated tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Configured root or native cwd enters the shared observer. Watch, polling,
 *   platform and case-policy seams must agree with the native input corpus;
 *   they do not replace the observer's default filesystem reads. Neither an OS
 *   label nor declared polling proves a universal notification or case policy.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Verdict sets deduplicate importer spellings before graph work. For E host
 *   graphs and I importers, lookup can scan G file keys per missed exact lookup
 *   with native identity comparisons; selected nodes create reload promises.
 *   Registration and polling delegate input indexing, evidence serialization,
 *   native metadata/content checks and per-tick probe limits to the observer.
 *   The first delivery of a generation compares its recorded inputs once with
 *   those of each earlier group of its project.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   One observer shares compiler-input subscriptions across served modules using
 *   their generation evidence; replace supplies the capture token so stale
 *   registration does not acknowledge a change since compilation began.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Watcherless attachment clears preceding registrations and releases their
 *   scopes and poller; it acquires none. Watching attachment retains
 *   precompilation observation. The observer retains input/evidence/owner indexes
 *   and bounded scope/history populations, without a total input-byte bound. An
 *   earlier generation's group ends when its importers were taken over; one with
 *   a changed input not yet reported keeps it. Forget removes that owner's
 *   claims; dispose clears entries/timers and attempts independent handle closes,
 *   suppressing close errors. Server/root association survives for re-registration
 *   during overlap; reload tasks already handed to Vite are not cancelled here.
 */
export function createViteServeInputWatch(
  operations: Partial<InputObserverOperations> = {},
  /** Where the polling override of Vite's watcher is read from. */
  environment: NodeJS.ProcessEnv = process.env,
): ViteServeInputWatch {
  let server: ViteDevServerLike | undefined;
  let watching = false;
  const groupByImporter = new Map<string, string>();
  const groups = new Map<string, InputGroup>();
  const observer = createInputObserver(
    ({ invalidate, reload, reloadInputs }) => {
      if (server === undefined) return;
      const affected = new Set<string>();
      for (const owner of reload) {
        const group = groups.get(owner);
        if (group === undefined) {
          affected.add(owner);
          continue;
        }
        group.needsRegistration = true;
        const files = reloadInputs?.get(owner);
        for (const importer of group.importers.keys())
          if (files === undefined || dependsOn(group, importer, files)) {
            affected.add(importer);
            group.importers.set(importer, true);
          }
      }
      if (affected.size !== 0) reloadImporters(server, affected);
      if (invalidate.size !== 0)
        invalidateImporters(
          server,
          new Set([...invalidate].filter((owner) => !affected.has(owner))),
        );
    },
    operations,
    true,
  );
  const forgetGroup = (importer: string) => {
    const key = groupByImporter.get(importer);
    if (key === undefined) return;
    groupByImporter.delete(importer);
    const group = groups.get(key)!;
    group.importers.delete(importer);
    if (group.importers.size === 0) {
      groups.delete(key);
      observer.forget(key);
    }
  };
  /**
   * Move the importers of the project's earlier generations into `next`, and
   * return the owners of the groups that emptied.
   *
   * An edit delivers only the modules it reached, so every other importer would
   * keep the generation that delivered it, with a whole project's graph and
   * input list, for as long as the server runs. An importer moves when `next`
   * recorded the same state for each input it depends on: its output is current
   * there too. One whose reload was already requested moves as well, since the
   * server holds no output of it until its next delivery registers it again. An
   * importer with a changed input nobody reported yet stays, and is reported.
   */
  const takeOver = (key: string, next: InputGroup): string[] => {
    const emptied: string[] = [];
    let states: Map<string, string> | undefined;
    for (const [owner, group] of groups) {
      if (group === next || group.project !== next.project) continue;
      const held = (states ??= new Map(
        next.inputs.map((input) => [input.file, inputState(input)]),
      ));
      const moved = new Set(
        group.inputs
          .filter((input) => held.get(input.file) !== inputState(input))
          .map((input) => input.file),
      );
      for (const [importer, reported] of group.importers) {
        if (!reported && dependsOn(group, importer, moved)) continue;
        group.importers.delete(importer);
        groupByImporter.set(importer, key);
        next.importers.set(importer, reported);
      }
      if (group.importers.size !== 0) continue;
      groups.delete(owner);
      emptied.push(owner);
    }
    return emptied;
  };
  const dispose = () => {
    groupByImporter.clear();
    groups.clear();
    return observer.dispose();
  };
  return {
    attach(next) {
      server = next;
      watching = next.config?.server?.watch !== null;
      if (!watching) {
        // dispose clears registrations and closes handles synchronously; its
        // Promise exposes the common observer lifecycle to asynchronous owners.
        void dispose();
        return;
      }
      observer.open(
        next.config?.root ?? process.cwd(),
        hostDeclaresPolling(
          environment,
          next.config?.server?.watch?.usePolling === true,
        ),
      );
    },
    begin: () => observer.begin(),
    // The attached server is kept across overlapping Vite restart containers.
    dispose,
    forget: (importer) => {
      forgetGroup(path.resolve(importer));
      observer.forget(importer);
    },
    replace: (importer, inputs, failed, startedAt) => {
      if (!watching) return;
      if (!failed) forgetGroup(path.resolve(importer));
      observer.replace(importer, inputs, failed, startedAt);
    },
    replaceGeneration(
      importer,
      startedAt,
      owner,
      project,
      inputs,
      local,
      affected,
    ) {
      if (!watching) return false;
      importer = path.resolve(importer);
      owner = path.resolve(owner);
      let group = groups.get(owner);
      if (
        inputs.length === 0 ||
        importer === owner ||
        (group !== undefined && group.inputs !== inputs)
      )
        return false;
      if (groupByImporter.get(importer) !== owner) forgetGroup(importer);
      let emptied: string[] = [];
      if (group === undefined) {
        group = {
          affected,
          importers: new Map(),
          inputs,
          needsRegistration: true,
          project,
        };
        groups.set(owner, group);
        emptied = takeOver(owner, group);
      }
      groupByImporter.set(importer, owner);
      group.importers.set(importer, false);
      if (group.needsRegistration) {
        group.needsRegistration = false;
        // After the take-over, so a change this proof finds reaches the
        // importers that joined, and before the release of the groups they
        // left, so the inputs both hold stay observed.
        observer.replace(owner, inputs, false, startedAt);
      }
      for (const released of emptied) observer.forget(released);
      observer.replace(importer, local, false, startedAt);
      return true;
    },
  };
}

/** The importers that share one generation's recorded inputs. */
interface InputGroup {
  affected: Parameters<NonNullable<TtscTransformHooks["watchGeneration"]>>[4];

  /** Each importer, with whether its reload was requested since it joined. */
  importers: Map<string, boolean>;

  inputs: readonly TtscWatchInput[];
  needsRegistration: boolean;

  /** The project the generation compiled. */
  project: string;
}

/** Whether `importer` depends on a changed input, or cannot rule it out. */
function dependsOn(
  group: InputGroup,
  importer: string,
  changed: ReadonlySet<string>,
): boolean {
  try {
    return group.affected(importer, changed);
  } catch {
    return true;
  }
}

/** The recorded state of an input, as one comparable text. */
function inputState(input: TtscWatchInput): string {
  return JSON.stringify(input.evidence ?? null);
}
