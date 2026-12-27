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
 *
 * @evidence contracts/testing.md#behavioral-verification The walk of the test utilities answers for objects and functions the case creates.
 * @evidence contracts/testing.md#independent-expectations The language defines which of these references keeps its target alive.
 * @evidence contracts/testing.md#distinguishing-cases A variable that only another function of the scope names contrasts with one no function names, and a `Map` with a `WeakMap`.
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
  ledger.throwIfFailed("a reference was judged wrongly");
}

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
};

const KNOWING: Record<string, (target: object) => object> = {
  "a weak reference": (target) => new WeakRef(target),
  "a weak map": (target) => new WeakMap([[target, target]]),
  "a weak set": (target) => new WeakSet([target]),
  "a variable no function names": (target) => {
    const own = [target];
    return own.length === 1 ? () => undefined : {};
  },
};
