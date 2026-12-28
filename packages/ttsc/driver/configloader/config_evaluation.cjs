"use strict";

// The program of a process that evaluates one executable config of a plugin.
//
// Loader sends this text to Node.js for a JavaScript config and writes it beside
// the loader of a TypeScript config. Everything a process owns comes in as a
// parameter: `host` is `process`, `resolutions` the exports of the resolution
// input recorder (resolutioninputs.Recorder), and `read` the plugin's own
// function, which turns what the config exports into a plain value.
const { pathToFileURL } = require("node:url");

module.exports = { runConfigLoader, runScriptConfigLoader };

// runScriptConfigLoader evaluates the JavaScript config that the host's first
// argument names.
function runScriptConfigLoader(resolutions, host, read) {
  const file = host.argv[1];
  return runConfigLoader(
    resolutions,
    host,
    read,
    () => import(pathToFileURL(file).href),
    file,
  );
}

// runConfigLoader writes one JSON answer to the last line of the host's standard
// output: the value of the config or the reason of a failure, with the inputs
// the evaluation read. `load` imports the config, and `entry` names a config that
// no resolution leads to.
async function runConfigLoader(resolutions, host, read, load, entry) {
  // Standard output carries the answer, so what the config prints goes to
  // standard error (samchon/ttsc#2931). A process the config starts inherits the
  // descriptor and not this writer. The line break keeps its text off the line
  // of the answer.
  const write = host.stdout.write.bind(host.stdout);
  const answer = (payload, done) => write(`\n${JSON.stringify(payload)}`, done);
  host.stdout.write = host.stderr.write.bind(host.stderr);
  let recorder;
  try {
    recorder = resolutions.createResolutionInputRecorder();
    if (entry !== undefined) recorder.recordFile(entry);
    // Every resolution the config makes is recorded: through a resolve hook,
    // and on a runtime whose require.resolve bypasses the hooks, through the
    // one entry point it reaches (samchon/ttsc#1523).
    resolutions.observeResolutions(recorder);
    const value = await read(await load());
    // The inputs are complete only after the whole evaluation.
    answer({ value, ...observationsOf(recorder) });
  } catch (error) {
    // The stack is for the reader and goes to stderr. The reason is for the
    // parent, which reads stdout as the payload channel either way. The exit
    // code is set first, so a callback that never fires still fails the load,
    // and the exit waits for the write, because process.exit abandons a pending
    // pipe write.
    host.stderr.write(error && error.stack ? error.stack : String(error));
    host.exitCode = 1;
    // A failure stands until one of its inputs changes, and the broken file can
    // be one the config imports (samchon/ttsc#2803, samchon/ttsc#2839). An
    // answer without observations tells the parent that the inputs are unknown.
    let observations;
    try {
      observations = observationsOf(recorder);
    } catch {}
    answer(
      {
        __ttscLoaderError:
          error && error.message ? String(error.message) : String(error),
        ...observations,
      },
      () => host.exit(1),
    );
  }
}

function observationsOf(recorder) {
  const { complete, hashes, inputs, realpaths } = recorder.finish();
  return { complete, hashes, inputs, realpaths };
}
