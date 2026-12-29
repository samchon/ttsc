// Packs the declaration graph reachable from Typia's editor surface. Every
// transitive declaration is real; missing packages fail generation instead of
// being hidden behind ambient-any modules.

const path = require("path");

const { writeTypiaPack } = require("./typia-dependency-graph.cjs");

const websiteRoot = path.resolve(__dirname, "..");
const outFile = path.join(websiteRoot, "src", "compiler", "typia-types.json");

function packTypiaTypes(options = {}) {
  return writeTypiaPack({
    websiteRoot,
    kind: "types",
    outFile,
    label: "build:typia-types",
    keyPrefix: "file:///node_modules/",
    ...options,
  });
}

if (require.main === module) packTypiaTypes();

module.exports = packTypiaTypes;
