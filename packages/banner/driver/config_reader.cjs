"use strict";

// What the driver reads out of an executable banner.config. The process that
// evaluates the config calls it with what the config exports
// (configloader.Loader).
module.exports = readBannerConfig;

// readBannerConfig unwraps the default export of a module and of a transpiled
// default below it, up to an object that has a text of its own.
async function readBannerConfig(exported) {
  let current = hasDefault(exported) ? exported.default : exported;
  for (let depth = 0; depth < 8; depth++) {
    if (hasText(current) || !hasDefault(current)) break;
    current = current.default;
  }
  const value = typeof current === "function" ? await current() : current;
  if (!hasText(value))
    throw new Error(
      'config file must export an object with a non-empty "text" string',
    );
  return { text: value.text };
}

function hasDefault(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.prototype.hasOwnProperty.call(value, "default")
  );
}

function hasText(value) {
  return (
    value !== null && typeof value === "object" && typeof value.text === "string"
  );
}
