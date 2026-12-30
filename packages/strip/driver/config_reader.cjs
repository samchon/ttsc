"use strict";

// What the driver reads out of an executable strip.config. The process that
// evaluates the config calls it with what the config exports
// (configloader.Loader).
module.exports = readStripConfig;

// readStripConfig unwraps every default export around the config object and
// returns the plain JSON value of it.
async function readStripConfig(exported) {
  let current = exported;
  for (let depth = 0; depth < 8; depth++) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.prototype.hasOwnProperty.call(current, "default")
    )
      break;
    current = current.default;
  }
  const value = typeof current === "function" ? await current() : current;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("strip config file must export an object");
  return JSON.parse(JSON.stringify(value));
}
