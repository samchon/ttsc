import { type ResidentCheckWatchChange } from "../../compiler/internal/build/ResidentCheckWatchChange";
import { type WatchInputChange } from "./watch/WatchInputChange";

/**
 * Coalesces filesystem events until the next resident check-watch cycle.
 *
 * A full reload dominates every narrower signal. Program invalidation remains
 * distinct so compiler or project-input membership changes can cold-load the
 * Program without discarding the selected execution or restarting the sidecar.
 *
 * A batch whose every event named its path is `complete`: nothing else changed
 * since the previous batch. A batch of a delegated project alone certifies that
 * nothing the root project reads changed.
 *
 * A watcher that failed may never report again, so {@link lose} withdraws both
 * certifications. Every later batch then asks for a whole Program load, because
 * a host updates only the files a batch names. A missed change to a config,
 * response file or plugin input can also invalidate the selected execution
 * itself (#3218).
 *
 * Once every watch stands again, {@link regain} lets the loss end with the next
 * batch. That one still reads everything, since what changed in between was
 * announced to nobody (samchon/ttsc#3642).
 *
 * While a watch is missing, its owner can compare every input with what it last
 * read instead. {@link compare} tells that nothing unnamed changed, and the next
 * batch is an ordinary one. A drive that ends every watch would otherwise load
 * everything for each save (samchon/ttsc#3905).
 *
 * @evidence contracts/common.md#principled-implementation Two path sets preserve changed versus declared external inputs, while reload dominates and clears narrower state; program invalidation remains a separate supported signal. A loss is kept apart from the events, so an answer about it changes no event.
 * @evidence contracts/common.md#clear-and-simple-design push folds event precedence and take transfers one deterministic batch then resets; callers own the scheduling and native path identity supplied here.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The reload/compiler/config distinctions come from watcher protocol semantics rather than an event-count threshold or fixture-specific path.
 * @evidence contracts/common.md#meaningful-documentation Native class and method paragraphs explain signal dominance, external membership and reset ownership; members receive no checklist tags.
 * @evidence contracts/performance.md#efficient-algorithms At most two Set insertions retain each event path, including string hashing/equality work. Draining sorts each distinct population with string comparisons and allocates returned references; retained path bytes grow with unique spellings until take or escalation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This accumulator merges delivery data, not completed or in-flight producer work; the caller owns scheduling checks and the session owns process reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The pending cycle owns distinct path strings and releases them on take or escalation; population is bounded by distinct events between cycles, without a separate numeric cap if the caller stops draining.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Coalesces event paths held as opaque strings; it resolves no path and touches no filesystem.
 */
export class PendingResidentCheckWatchChanges {
  private readonly changed = new Set<string>();
  /** Whether a comparison answers for the loss until the next batch. */
  private compared = false;
  private readonly external = new Set<string>();
  private delegated = false;
  private invalidate = false;
  private loss: "program" | "execution" | undefined;
  /** Whether the next batch is the last one the loss decides. */
  private regained = false;
  private reload = false;
  private unnamed = false;
  /** Whether anything but a delegated project's change arrived. */
  private root = false;

  /**
   * Fold one filesystem event into the pending cycle.
   *
   * A config or plugin change, an unclassified unnamed compiler change, or an
   * explicit `reload` discards narrower signals. An event qualified by
   * `invalidate` already requests a whole Program load and may omit its path.
   * Named paths join the changed set. Declared project inputs join the external
   * set as well.
   *
   * @evidence contracts/common.md#principled-implementation Reload precedence is checked before incremental folding, and project events are included in both changed and external sets as required by resident checks.
   * @evidence contracts/common.md#clear-and-simple-design One method updates the three signal forms and path sets, preserving the take boundary as the sole batch transfer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unnamed compiler events without explicit Program invalidation conservatively reload selection. The accumulator keeps the topology's classification and never fabricates a changed path.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs identify escalation triggers and distinguish changed from external inputs, with prose separated from tags.
   * @evidence contracts/performance.md#efficient-algorithms Normal events use at most two Set insertions, including path-string hashing and equality; escalation releases both populations rather than rebuilding an event history.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Folding duplicate delivery paths establishes no shared computation result; actual check scheduling and resident reuse belong to consumers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources This accumulator retains unique paths until take or full reload; no bound independent of the caller's drain rate is imposed.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Records event paths as opaque strings in sets and compares only event kinds; it resolves no path and touches no filesystem.
   */
  public push(change?: WatchInputChange, reload = false): void {
    this.root = true;
    if (reload || change?.kind === "config" || change?.kind === "plugin") {
      this.reload = true;
      this.invalidate = false;
      this.changed.clear();
      this.external.clear();
      return;
    }
    if (this.reload) return;
    if (change?.invalidate === true) this.invalidate = true;
    if (change?.path === undefined) {
      this.unnamed = true;
      if (change?.kind === "compiler" && change.invalidate !== true) {
        this.reload = true;
        this.invalidate = false;
        this.changed.clear();
        this.external.clear();
      }
      return;
    }
    this.changed.add(change.path);
    if (change.kind === "project") this.external.add(change.path);
  }

  /**
   * Record that a delegated workspace project's own inputs changed. Alone, it
   * certifies that nothing the root project reads did. Any other event in the
   * same cycle, or an earlier {@link lose}, makes the cycle an ordinary one.
   *
   * @evidence contracts/common.md#principled-implementation A delegated project's own watch reports it, so the root's inputs are known unchanged only while no root event joined the cycle and the root's watch lost nothing.
   * @evidence contracts/common.md#clear-and-simple-design One flag records the origin; take alone decides whether it stands.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Any root event, named or not, makes the cycle ordinary rather than trusting the delegated origin.
   * @evidence contracts/common.md#meaningful-documentation The comment states what the record certifies and what cancels it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It sets a flag without touching a path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The flag lets the session reuse the root's results; it computes nothing itself.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One boolean, reset by take.
   */
  public pushDelegated(): void {
    this.delegated = true;
  }

  /**
   * Record that a watcher failed or a path cannot be watched, so later batches
   * may miss a change. The strongest loss decides every batch until
   * {@link regain}. A new loss withdraws the effect of both {@link regain} and
   * {@link compare}.
   *
   * @param reload True when the watcher covered inputs that select execution,
   *   including configs, response files and declared reload paths. A new
   *   Program alone could still run an old plugin.
   * @evidence contracts/common.md#principled-implementation Only the owner of the watches can prove that coverage returned, so the withdrawal lasts until it says so.
   * @evidence contracts/common.md#clear-and-simple-design The loss sets the minimum action of each batch and touches no event, so take joins the two.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No time limit or retry count restores the certification; a reopened watch or a comparison does.
   * @evidence contracts/common.md#meaningful-documentation The comment states both causes and what ends the effect.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A loss costs three assignments.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The host decides what an uncertified batch makes it read again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One loss level survives drains until coverage returns.
   */
  public lose(reload?: true): void {
    this.compared = false;
    this.regained = false;
    if (this.loss !== "execution") this.loss = reload ? "execution" : "program";
  }

  /**
   * Record that every watch stands again. The batch taken next still loads
   * everything, and the ones after it are ordinary.
   *
   * @evidence contracts/common.md#principled-implementation A change made while a watch was missing reached nobody. Only a load that begins after the watches stand can cover it.
   * @evidence contracts/common.md#clear-and-simple-design One flag marks the last batch the loss decides; take alone ends the loss.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The loss never ends here, or the batch that has to read the missed changes would look complete.
   * @evidence contracts/common.md#meaningful-documentation The summary states which batch is the first ordinary one.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidence contracts/performance.md#reuse-equivalent-work After one whole load the hosts keep their Programs again.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One boolean, reset by take or a new loss.
   */
  public regain(): void {
    this.regained = this.loss !== undefined;
  }

  /**
   * Record the answer of a comparison of every input with what the watch last
   * read. What it found was pushed before this call.
   *
   * @param answered Whether the comparison reached every input. The next batch
   *   is then an ordinary one, and the loss decides the batches after it
   *   again.
   * @evidence contracts/common.md#principled-implementation A completed comparison names every change that a missing watch did not, so the batch that follows it is complete. The watch is still missing, so the answer covers no later batch.
   * @evidence contracts/common.md#clear-and-simple-design One flag stands beside the loss, and take reads both.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An incomplete comparison withdraws an earlier answer instead of keeping it.
   * @evidence contracts/common.md#meaningful-documentation The parameter states which batch the answer covers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidence contracts/performance.md#reuse-equivalent-work The hosts keep their Programs and the selected execution for the batch.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One boolean, reset by take or a new loss.
   */
  public compare(answered: boolean): void {
    this.compared = answered;
  }

  /** Whether {@link lose} was called and no batch has ended that loss since. */
  public get lost(): boolean {
    return this.loss !== undefined;
  }

  /**
   * Whether a change may have reached nobody, so that no result stands because
   * nothing was reported.
   */
  public get mayMissChanges(): boolean {
    return this.lost && !this.compared;
  }

  /**
   * Return everything accumulated since the last call, with paths sorted, and
   * reset to empty. Only a loss that {@link regain} did not mark outlasts the
   * call.
   *
   * @evidence contracts/common.md#principled-implementation Sorted arrays carry named changes. Source loss invalidates the Program because a host can miss an edit. Loss of execution inputs forces a reload even after draining, since silence cannot prove the selected execution current. A comparison replaces both for the one batch it answers. The first drain after the watches stand again covers what they missed.
   * @evidence contracts/common.md#clear-and-simple-design Batch construction and complete state reset stay in the same synchronous operation, without exposing mutable sets to consumers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Absent fields remain omitted in this watch batch instead of using consumer-specific sentinels; the wire adapter separately selects protocol fields and handles coordinator-only reload.
   * @evidence contracts/common.md#meaningful-documentation The method documents deterministic path order and destructive drain semantics needed by callers.
   * @evidence contracts/performance.md#efficient-algorithms Each distinct path population is copied and sorted once, including path-string comparison costs; returned arrays scale with unique references and reset releases the accumulator's ownership.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Draining transfers delivery ownership and resets state; reusing an earlier batch would replay effects rather than share equivalent producer work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Ownership of arrays transfers to the caller while the accumulator clears its sets and flags; retaining returned batches is the consumer's responsibility.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Draining reads and clears this instance's flags and opaque path sets without resolving filesystem identity or calling a native process API.
   */
  public take(): ResidentCheckWatchChange {
    const loss = this.mayMissChanges ? this.loss : undefined;
    const change: ResidentCheckWatchChange =
      this.reload || loss === "execution"
        ? { reload: true }
        : {
            ...(this.delegated && !this.root && loss === undefined
              ? { delegated: true as const }
              : {}),
            ...(this.invalidate || loss !== undefined
              ? { invalidate: true }
              : {}),
            ...(this.changed.size === 0
              ? {}
              : { changed: [...this.changed].sort() }),
            ...(this.external.size === 0
              ? {}
              : { external: [...this.external].sort() }),
            ...(loss !== undefined || this.unnamed || this.changed.size === 0
              ? {}
              : { complete: true as const }),
          };
    if (this.regained) this.loss = undefined;
    this.compared = false;
    this.regained = false;
    this.delegated = false;
    this.reload = false;
    this.root = false;
    this.unnamed = false;
    this.invalidate = false;
    this.changed.clear();
    this.external.clear();
    return change;
  }
}
