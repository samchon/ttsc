/**
 * Run every listener in the context of the code that added it.
 *
 * Node runs a listener in the context of whoever emits. A listener that one
 * case leaves on an emitter it shares with others, such as `process`, would
 * then do its deeds in the name of the case that happens to emit.
 *
 * A bound listener names the original in `listener`, as Node's own wrapper of
 * `once` does, so removing and listing find the original.
 *
 * @param target The two classes whose prototypes every emitter inherits.
 * @param bind Returns the function in the context of the present case.
 * @evidence contracts/common.md#principled-implementation Every emitter of Node and every event target adds through these prototypes, so the context is known where the listener is added and needs no search where it runs.
 * @evidence contracts/common.md#clear-and-simple-design `bind` belongs to createUnitRefusals; this file only gives each way of adding a listener the bound function and keeps Node's rules for removing it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Node's own functions still add, order, remove and check every listener. `once` is written again because Node's wrapper would hide the original behind two functions.
 * @evidence contracts/common.md#meaningful-documentation States whose context Node uses, what goes wrong with it and how a listener is still found.
 * @evidence contracts/portability.md#os-neutral-implementation Events are Node's own and behave the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Adding a listener costs one closure and running it one comparison.
 * @evidence contracts/performance.md#reuse-equivalent-work One listener of one event target keeps one function, by which the target also recognizes it when it is added again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The functions of an event target are held weakly by the target and the listener; those of an emitter live in the emitter alone.
 */
export function guardUnitListeners(
  target: {
    EventEmitter: { prototype: object };
    EventTarget: { prototype: object };
  },
  bind: (listener: Listener) => Listener,
): void {
  guardEmitters(target.EventEmitter.prototype as IEmitter, bind);
  guardTargets(target.EventTarget.prototype as ITarget, bind);
}

function guardEmitters(
  prototype: IEmitter,
  bind: (listener: Listener) => Listener,
): void {
  /** The wrappers of `once`, whose listener is bound already. */
  const wrappers = new WeakSet<Listener>();
  for (const [add, addOnce] of [
    ["on", "once"],
    ["prependListener", "prependOnceListener"],
  ] as const) {
    const original = prototype[add];
    const originalOnce = prototype[addOnce];
    prototype[add] = function (this: IEmitter, type, listener) {
      if (typeof listener !== "function" || wrappers.has(listener))
        return Reflect.apply(original, this, [type, listener]);
      const bound = bind(listener);
      if (bound !== listener) Object.assign(bound, { listener });
      return Reflect.apply(original, this, [type, bound]);
    };
    prototype[addOnce] = function (this: IEmitter, type, listener) {
      // Node refuses what is no function with an error of its own.
      if (typeof listener !== "function")
        return Reflect.apply(originalOnce, this, [type, listener]);
      const bound = bind(listener);
      let ran = false;
      const wrapper: Listener = (...args) => {
        if (ran) return undefined;
        ran = true;
        this.removeListener(type, wrapper);
        return Reflect.apply(bound, this, args);
      };
      wrappers.add(Object.assign(wrapper, { listener }));
      return this[add](type, wrapper);
    };
  }
  prototype.addListener = prototype.on;
}

function guardTargets(
  prototype: ITarget,
  bind: (listener: Listener) => Listener,
): void {
  const { addEventListener, removeEventListener } = prototype;
  const known = new WeakMap<object, WeakMap<object, IEntry>>();
  prototype.addEventListener = function (this: ITarget, ...args) {
    const [type, listener, ...options] = args;
    // Node ignores null and refuses the rest with an error of its own.
    if (!isObject(listener)) return Reflect.apply(addEventListener, this, args);
    const run = bind(function (this: unknown, ...event) {
      return typeof listener === "function"
        ? Reflect.apply(listener, this, event)
        : (listener as { handleEvent: Listener }).handleEvent(...event);
    });
    let entries = known.get(this);
    if (entries === undefined) known.set(this, (entries = new WeakMap()));
    let entry = entries.get(listener);
    if (entry !== undefined) entry.run = run;
    else {
      const created: IEntry = {
        run,
        added: function (this: unknown, ...event) {
          return Reflect.apply(created.run, this, event);
        },
      };
      entries.set(listener, (entry = created));
    }
    return Reflect.apply(addEventListener, this, [
      type,
      entry.added,
      ...options,
    ]);
  };
  prototype.removeEventListener = function (this: ITarget, ...args) {
    const [type, listener, ...options] = args;
    const entry = isObject(listener)
      ? known.get(this)?.get(listener)
      : undefined;
    return Reflect.apply(
      removeEventListener,
      this,
      entry === undefined ? args : [type, entry.added, ...options],
    );
  };
}

function isObject(value: unknown): value is object {
  return (
    typeof value === "function" || (typeof value === "object" && value !== null)
  );
}

type Listener = (this: unknown, ...args: any[]) => unknown;

/** What an event target got for one listener. */
interface IEntry {
  /** The function the target holds. */
  added: Listener;
  /** The listener in the context that added it last. */
  run: Listener;
}

type AddListener = (type: unknown, listener: Listener) => unknown;

/** The functions of Node's emitter that take a listener. */
interface IEmitter {
  addListener: AddListener;
  on: AddListener;
  once: AddListener;
  prependListener: AddListener;
  prependOnceListener: AddListener;
  removeListener: AddListener;
}

/** The functions of an event target that take a listener. */
interface ITarget {
  addEventListener: (...args: unknown[]) => unknown;
  removeEventListener: (...args: unknown[]) => unknown;
}
