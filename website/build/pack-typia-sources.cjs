// Packs the source graph reachable from the exact Typia installation used by
// the playground wasm. Package membership is derived from real imports and
// export maps by typia-dependency-graph.cjs.

const path = require("path");

const {
  rewriteSourceManifest,
  writeTypiaPack,
} = require("./typia-dependency-graph.cjs");

const websiteRoot = path.resolve(__dirname, "..");
const outFile = path.join(websiteRoot, "public", "compiler", "typia-pack.json");

function packTypiaSources(options = {}) {
  return writeTypiaPack({
    websiteRoot,
    kind: "source",
    outFile,
    label: "pack-typia-sources",
    transformManifest: (pkg) => rewriteSourceManifest(pkg.manifest, pkg.root),
    ...options,
  });
}

if (require.main === module) packTypiaSources();

module.exports = packTypiaSources;
