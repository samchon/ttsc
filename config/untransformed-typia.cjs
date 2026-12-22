"use strict";
/**
 * Stands in for typia in the authored sources a unit loads.
 *
 * The unit loaders compile one file at a time and apply no transform, so typia
 * would throw from every call that needs one, and a product that reports the
 * error can leave its client waiting. This stand-in refuses the call through
 * the unit guard, which fails the case. Loading the module is no call: a case
 * may load a source whose typia calls it never reaches.
 */
const Module = require("node:module");
const path = require("node:path");

const GUARD = path.resolve(
  __dirname,
  "../tests/utils/src/internal/installUnitProcessGuard.cjs",
);

function untransformed(name) {
  return new Proxy(() => undefined, {
    get: (_target, key) =>
      // The interop helper asks this to choose between the module and a default.
      key === "__esModule" || typeof key === "symbol"
        ? undefined
        : untransformed(`${name}.${key}`),
    apply: () => {
      const deed = `call ${name}, which only the typia transform can compile`;
      // Only a unit worker preloads the guard; requiring it would install it.
      // The `require` of a module that ESM imported has no `cache` of its own.
      const guard = Module._cache[GUARD];
      if (guard === undefined) throw new Error(`This process cannot ${deed}`);
      return guard.exports.refuse(deed);
    },
  });
}

module.exports = untransformed("typia");
