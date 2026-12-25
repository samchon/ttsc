import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Keep what the unit guard refused, per case.
 *
 * `refuse` throws, and also tells the deed: product code that catches the error
 * must not turn the refusal into an ordinary fallback. A deed is a phrase such
 * as `start go env`. `enter` opens a case and returns the function that lists
 * its refused deeds. `onRefused` receives each as it happens, because the case
 * may wait for what was refused, or be over; without it, the caller judges the
 * list.
 *
 * A case owns everything it started, so a timer or promise it left behind is
 * counted for it even while another case runs. A deed outside every case, such
 * as one of a preload, an exit listener or another thread, goes to `announce`.
 *
 * A listener of an event emitter runs in the context of whoever emits, not of
 * whoever added it. `bind` therefore keeps the present case for a function that
 * another case may call, and guardUnitListeners binds every listener so. Every
 * deed also carries the stack that shows the code that asked.
 *
 * @param announce Receives a deed that belongs to no known case.
 * @evidence contracts/common.md#principled-implementation The deed is told where it is refused, so no handler between it and the runner can lose it. Node's own asynchronous context names the case, and no case is named without it.
 * @evidence contracts/common.md#clear-and-simple-design One closure scopes every kind of refusal to its case; each guard only recognizes its own deeds, and what a deed means for the run belongs to UnitWorkerPool.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal always throws, and always reaches its case's record or `announce`, even when the caller swallows the error.
 * @evidence contracts/common.md#meaningful-documentation States why a refusal is told as well as thrown, what a deed looks like, which case owns it and what needs `bind`.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The record holds text and asks the system nothing.
 * @evidence contracts/performance.md#efficient-algorithms A refusal costs one lookup and one append.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every refusal belongs to the case that caused it; none is shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A case's record lives as long as its reader or something the case started; none is held here.
 */
export function createUnitRefusals(
  announce: (deed: string, stack: string) => void,
): {
  /** The function in the present case, or itself outside every case. */
  bind(run: Run): Run;
  enter(
    name: string,
    onRefused?: (deed: string, stack: string) => void,
  ): () => readonly string[];
  /** `asked` is the stack of the code that asked, if it is not the caller. */
  refuse(deed: string, asked?: string): never;
} {
  const running = new AsyncLocalStorage<ICase>();
  return {
    bind: (run) => {
      const own = running.getStore();
      if (own === undefined) return run;
      return function (this: unknown, ...args) {
        return running.getStore() === own
          ? Reflect.apply(run, this, args)
          : running.run(own, () => Reflect.apply(run, this, args));
      };
    },
    enter: (name, onRefused) => {
      const refusals: string[] = [];
      running.enterWith({
        name,
        tell: (deed, stack) => {
          refusals.push(deed);
          onRefused?.(deed, stack);
        },
      });
      return () => refusals;
    },
    refuse: (deed, asked) => {
      const own = running.getStore();
      const error = new Error(
        `A unit case must not ${deed}${own ? `: ${own.name}` : ""}`,
      );
      (own?.tell ?? announce)(deed, asked ?? String(error.stack));
      throw error;
    },
  };
}

type Run = (this: unknown, ...args: any[]) => unknown;

interface ICase {
  name: string;
  tell: (deed: string, stack: string) => void;
}
