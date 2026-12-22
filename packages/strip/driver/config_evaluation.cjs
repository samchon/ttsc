"use strict";

// The program of a process that evaluates one executable strip.config.
//
// The driver sends this text to Node.js for a JavaScript config and writes it
// beside the loader of a TypeScript config. Everything a process owns comes in
// as a parameter: `host` is `process`, and `resolutions` the exports of the
// resolution input recorder (resolutioninputs.Recorder).
const { pathToFileURL } = require("node:url");

module.exports = { runStripConfigLoader, runStripScriptConfigLoader };

// runStripScriptConfigLoader evaluates the JavaScript config that the host's
// first argument names.
function runStripScriptConfigLoader(resolutions, host) {
  const file = host.argv[1];
  return runStripConfigLoader(
    resolutions,
    host,
    () => import(pathToFileURL(file).href),
    file,
  );
}

// runStripConfigLoader writes one JSON answer to the host's standard output: the
// value of the config with the inputs its evaluation read, or the reason of a
// failure. `load` imports the config, and `entry` names a config that no
// resolution leads to.
async function runStripConfigLoader(resolutions, host, load, entry) {
  try {
    const recorder = resolutions.createResolutionInputRecorder();
    if (entry !== undefined) recorder.recordFile(entry);
    // Every resolution the config makes is recorded: through a resolve hook,
    // and on a runtime whose require.resolve bypasses the hooks, through the
    // one entry point it reaches (samchon/ttsc#1523).
    resolutions.observeResolutions(recorder);
    const value = await evaluateStripConfig(await load());
    // The inputs are complete only after the whole evaluation.
    const { complete, hashes, inputs, realpaths } = recorder.finish();
    host.stdout.write(
      JSON.stringify({ value, complete, hashes, inputs, realpaths }),
    );
  } catch (error) {
    // The stack is for the reader and goes to stderr. The reason is for the
    // parent, which reads stdout as the payload channel either way. The exit
    // code is set first, so a callback that never fires still fails the load,
    // and the exit waits for the write, because process.exit abandons a pending
    // pipe write.
    host.stderr.write(error && error.stack ? error.stack : String(error));
    host.exitCode = 1;
    host.stdout.write(
      JSON.stringify({
        __ttscLoaderError:
          error && error.message ? String(error.message) : String(error),
      }),
      () => host.exit(1),
    );
  }
}

// evaluateStripConfig unwraps every default export around the config object and
// returns the plain JSON value of it.
async function evaluateStripConfig(exported) {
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
