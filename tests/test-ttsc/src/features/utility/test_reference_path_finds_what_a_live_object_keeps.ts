import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { referencePath } from "../../../../utils/src/internal/referencePath";

/**
 * Verifies the walk by which cases prove a release finds every kind of
 * reference that keeps an object, and none that does not.
 *
 * A kind the walk overlooks would let the leak it hides pass in every case that
 * relies on the walk (samchon/ttsc#3601).
 *
 * 1. Let an owner hold a target in each way, and require a path to it.
 * 2. Let an owner know a target without keeping it, and require no path.
 * 3. Let an owner reach what the engine does not show, and require an error in
 *    place of an answer, unless a target is found elsewhere.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk of the test utilities answers for objects and functions the case creates.
 * @evidence contracts/testing.md#independent-expectations The language defines which of these references keeps its target alive.
 * @evidence contracts/testing.md#distinguishing-cases A variable that only another function of the scope names contrasts with one no function names, a `Map` with a `WeakMap`, a weak key in reach with one out of it, and the state of a module with its imports.
 * @evidence contracts/testing.md#execution-ownership In-process and without files; nothing is started or collected.
 */
export function test_reference_path_finds_what_a_live_object_keeps(): void {
  const ledger = new TestFailureLedger();
  for (const [kind, own] of Object.entries(KEEPING))
    ledger.row(kind, () => {
      const target = {};
      assert.notEqual(referencePath([own(target)], [{}, target]), undefined);
    });
  for (const [kind, own] of Object.entries(KNOWING))
    ledger.row(kind, () => {
      const target = {};
      assert.equal(referencePath([own(target)], [target]), undefined);
    });
  for (const [kind, own] of Object.entries(HIDING))
    ledger.row(kind, () => {
      const target = {};
      const owner = own(target);
      assert.throws(
        () => referencePath([owner], [target]),
        /cannot look into owner 0$/,
      );
      assert.notEqual(referencePath([owner, [target]], [target]), undefined);
    });
  ledger.throwIfFailed("a reference was judged wrongly");
}

/** The state of this module, which each of its functions reaches. */
const STATE: { target?: object } = {};

const KEEPING: Record<string, (target: object) => object> = {
  "the owner itself": (target) => target,
  "a nested property": (target) => ({ a: { b: target } }),
  "a symbol": (target) => ({ [Symbol("a")]: target }),
  "an element": (target) => [[target]],
  "a map's key": (target) => new Map([[target, 1]]),
  "a map's value": (target) => new Map([["a", target]]),
  "a set's member": (target) => new Set([target]),
  "an accessor": (target) =>
    Object.defineProperty({}, "a", { get: () => target }),
  "a variable the function names": (target) => () => target,
  "a variable of an outer function": (target) => {
    const outer = () => {
      const inner = () => target;
      return inner;
    };
    return outer();
  },
  "a variable another function of the scope names": (target) => {
    const other = () => target;
    other();
    return () => undefined;
  },
  "a bound argument": (target) => Object.is.bind(undefined, target),
  "a bound receiver": (target) => Object.is.bind(target),
  "a settled promise": (target) => Promise.resolve(target),
  "a proxy": (target) => new Proxy(target, {}),
  "a weak map whose key is held too": (target) => {
    const key = {};
    return { key, map: new WeakMap([[key, target]]) };
  },
  "a weak map whose key is found after it": (target) => {
    const key = {};
    return { deep: { deeper: { key } }, map: new WeakMap([[key, target]]) };
  },
  "the state of the function's module": (target) => {
    STATE.target = target;
    return () => undefined;
  },
  "the state of a CommonJS module": (target) => {
    // Only the scope of a module holds an import of this name.
    const node_path_1 = {};
    const state = [target];
    const other = () => [node_path_1, state];
    other();
    return () => undefined;
  },
};

const KNOWING: Record<string, (target: object) => object> = {
  "a weak reference": (target) => new WeakRef(target),
  "a weak map": (target) => new WeakMap([[target, target]]),
  "a weak map whose key nobody holds": (target) => new WeakMap([[{}, target]]),
  "a weak set": (target) => new WeakSet([target]),
  "an import and a function of a CommonJS module": (target) => {
    const node_path_1 = { target };
    const helper = Object.assign(() => undefined, { target });
    const other = () => [node_path_1, helper];
    other();
    return () => undefined;
  },
  "a variable no function names": (target) => {
    const own = [target];
    return own.length === 1 ? () => undefined : {};
  },
};

/** Each may hold its target where no request of the inspector looks. */
const HIDING: Record<string, (target: object) => object> = {
  "a pending promise": (target) => {
    const pending = new Promise<void>(() => undefined);
    void pending.then(() => target);
    return pending;
  },
  "a function that settles a promise": (target) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    void promise.then(() => target);
    return resolve;
  },
  "a suspended generator": (target) => {
    const suspended = (function* () {
      yield;
      yield target;
    })();
    suspended.next();
    return suspended;
  },
};
