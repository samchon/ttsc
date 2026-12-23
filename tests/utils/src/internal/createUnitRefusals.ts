import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Keep what the unit guard refused, per case.
 *
 * `refuse` throws, and also records the deed for the runner: product code that
 * catches the error must not turn the refusal into an ordinary fallback. A deed
 * is a phrase such as `start go env`. `enter` opens a case and returns the
 * function that lists its refused deeds; `onRefused` receives each as it
 * happens, because the case may wait for what was refused, or be over.
 *
 * A case owns everything it started, so a timer or promise it left behind is
 * counted for it even while another case runs. Only a callback that Node runs
 * outside every case is counted for the case opened last.
 *
 * @evidence contracts/common.md#principled-implementation The record is made where the deed is refused, so no handler between it and the runner can lose it, and Node's own asynchronous context names the case.
 * @evidence contracts/common.md#clear-and-simple-design One closure scopes every kind of refusal to its case; each guard only recognizes its own deeds, and what a deed means for the run belongs to UnitWorkerPool.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal always throws and is always recorded and announced, even when the caller swallows the error.
 * @evidence contracts/common.md#meaningful-documentation States why a refusal is recorded as well as thrown, what a deed looks like and which case owns it.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The record holds text and asks the system nothing.
 * @evidence contracts/performance.md#efficient-algorithms A refusal costs one lookup and one append.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every refusal belongs to the case that caused it; none is shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A case's record lives as long as its reader or something the case started; only the last one is held here.
 */
export function createUnitRefusals(): {
  enter(
    name: string,
    onRefused?: (deed: string) => void,
  ): () => readonly string[];
  refuse(deed: string): never;
} {
  const running = new AsyncLocalStorage<ICase>();
  let last: ICase = { name: "", refusals: [] };
  return {
    enter: (name, onRefused) => {
      const own: ICase = { name, onRefused, refusals: [] };
      last = own;
      running.enterWith(own);
      return () => own.refusals;
    },
    refuse: (deed) => {
      const { name, onRefused, refusals } = running.getStore() ?? last;
      refusals.push(deed);
      onRefused?.(deed);
      throw new Error(`A unit case must not ${deed}: ${name}`);
    },
  };
}

interface ICase {
  name: string;
  onRefused?: (deed: string) => void;
  refusals: string[];
}
