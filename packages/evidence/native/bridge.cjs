"use strict";

// The program of a Node.js process that answers one question of the evidence
// graph. bridge.go passes this text to Node.js. `host` is that process.
const path = require("node:path");
const { createRequire } = require("node:module");

module.exports = { runEvidenceBridge };

// runEvidenceBridge calls one loader of the @ttsc/evidence that the project has
// installed. The host's arguments name the project and the loader, its input is
// the JSON request, and its output the JSON answer. A failure ends with exit
// code 1 and its reason on the error stream.
async function runEvidenceBridge(host) {
  try {
    const [, root, name] = host.argv;
    const manifest = createRequire(path.join(root, "package.json")).resolve(
      "@ttsc/evidence/package.json",
    );
    const loader = createRequire(manifest)(
      path.join(path.dirname(manifest), "lib", "internal", `${name}.js`),
    )[name];
    let input = "";
    // Decoded by the stream, because a character can span two chunks.
    host.stdin.setEncoding("utf8");
    for await (const chunk of host.stdin) input += chunk;
    host.stdout.write(JSON.stringify(await loader(JSON.parse(input))));
  } catch (error) {
    host.stderr.write(error instanceof Error ? error.message : String(error));
    host.exitCode = 1;
  }
}
