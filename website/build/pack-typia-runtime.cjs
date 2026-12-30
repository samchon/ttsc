// Packs the CommonJS graph reachable from Typia's exported runtime surface.
// Transitive packages are discovered from actual require/import statements.

const path = require("path");

const { writeTypiaPack } = require("./typia-dependency-graph.cjs");

const websiteRoot = path.resolve(__dirname, "..");
const outFile = path.join(
  websiteRoot,
  "public",
  "compiler",
  "typia-runtime-pack.json",
);

function packTypiaRuntime(options = {}) {
  return writeTypiaPack({
    websiteRoot,
    kind: "runtime",
    outFile,
    label: "pack-typia-runtime",
    ...options,
  });
}

if (require.main === module) packTypiaRuntime();

module.exports = packTypiaRuntime;
