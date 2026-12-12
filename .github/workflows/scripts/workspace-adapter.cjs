// One process per adapter sample. The same worker receives both sibling
// projects, a repeat delivery, a changed transform config and its restoration.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = process.cwd();

function adapter(name) {
  if (name === "metro") {
    process.env.TTSC_METRO_OPTIONS = JSON.stringify({
      upstreamTransformer: path.resolve(__dirname, "../../../tests/test-e2e/fixtures/shared/upstream.cjs"),
      projectRoot: root,
    });
    const metro = require("../../../packages/metro/lib/transformer.js");
    return async (filename, src) => (await metro.transform({
      filename, src, options: { projectRoot: root },
    })).ast.source;
  }
  const api = require("../../../packages/unplugin/lib/api.js");
  const cache = api.createTtscTransformCache();
  const options = api.resolveOptions({ projectRoot: root });
  return async (filename, src) => (await api.transformTtsc(
    path.resolve(filename), src, options, undefined, cache,
  ))?.code;
}

async function run() {
  const transform = adapter(process.argv[2]);
  const sources = ["a/main.ts", "b/main.ts"].map((filename) => ({
    filename, src: fs.readFileSync(filename, "utf8"),
  }));
  const timings = {};
  const deliver = async (phase, expected) => {
    const start = performance.now();
    const output = [];
    for (const { filename, src } of sources) output.push(await transform(filename, src));
    timings[phase] = performance.now() - start;
    assert.deepEqual(output.map((code) => code.match(/console\.(?:log|warn)/g)), expected);
    // Let the sampler close this phase's trace before the next request.
    await new Promise((resolve) => {
      process.once("message", resolve);
      process.send(phase);
    });
  };
  const initial = [["console.warn"], ["console.log"]];
  await deliver("cold", initial);
  await deliver("warm", initial);
  const config = "b.strip.json";
  const original = fs.readFileSync(config);
  fs.writeFileSync(config, JSON.stringify({ calls: ["console.log"] }));
  await deliver("edit", [["console.warn"], ["console.warn"]]);
  fs.writeFileSync(config, original);
  await deliver("revert", initial);
  console.log(JSON.stringify(timings));
}

run().finally(() => process.disconnect()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
