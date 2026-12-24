"use strict";

// The program of a Node.js process that answers one question of the evidence
// graph. bridge.go passes this text to Node.js. `host` is that process.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

module.exports = { runEvidenceBridge };

// runEvidenceBridge calls one loader of the @ttsc/evidence that the project has
// installed. The host's arguments name the project and the loader. The first line
// of its input is the JSON request, and the rest the source of the resolution
// input recorder (resolutioninputs.Recorder), which is too long for a Windows
// command line. The output is the JSON answer with `observed`: the runtime, and
// the modules the loader ran with every place they were looked for. A failure
// ends with exit code 1 and its reason on the error stream.
async function runEvidenceBridge(host) {
  try {
    const [, root, name] = host.argv;
    let input = "";
    // Decoded by the stream, because a character can span two chunks.
    host.stdin.setEncoding("utf8");
    for await (const chunk of host.stdin) input += chunk;
    const end = input.indexOf("\n");
    const resolutions = { exports: {} };
    new Function("module", "require", input.slice(end + 1))(
      resolutions,
      require,
    );
    const recorder = resolutions.exports.createResolutionInputRecorder();
    resolutions.exports.observeResolutions(recorder);
    const known = new Set(Object.keys(require.cache));
    const manifest = createRequire(path.join(root, "package.json")).resolve(
      "@ttsc/evidence/package.json",
    );
    const loader = createRequire(manifest)(
      path.join(path.dirname(manifest), "lib", "internal", `${name}.js`),
    )[name];
    const answer = await loader(JSON.parse(input.slice(0, end)));
    recordWebAssembly(recorder, known);
    host.stdout.write(
      JSON.stringify({
        ...answer,
        observed: { executable: host.execPath, ...recorder.finish() },
      }),
    );
  } catch (error) {
    host.stderr.write(error instanceof Error ? error.message : String(error));
    host.exitCode = 1;
  }
}

// recordWebAssembly records the .wasm files beside the modules that were loaded
// since `known`. Prisma's parser reads its own through the file system, which no
// resolution shows. It read them before this call, at the earliest when this
// process started.
function recordWebAssembly(recorder, known) {
  const directories = new Set();
  for (const file of Object.keys(require.cache))
    if (!known.has(file)) directories.add(path.dirname(file));
  for (const directory of directories)
    for (const name of fs.readdirSync(directory))
      if (name.endsWith(".wasm"))
        recorder.recordFile(path.join(directory, name), performance.timeOrigin);
}
