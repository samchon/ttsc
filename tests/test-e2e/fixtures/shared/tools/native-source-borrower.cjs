// Node capability workers inherit -r. These mutations belong to the main
// Runtime consumer; workers still run the product's runtime hooks.
if (!require("node:worker_threads").isMainThread) return;

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// The publication preload also runs by itself in the compact installed case.
require("./native-source-publication.cjs");
const root = path.dirname(__dirname);

// Direct excluded delivery and an owned consumer require share one upfront
// package. The stale JavaScript stays present; only Node's delivery entry is
// withdrawn between loads, so the second route must resolve the typed source.
const staleSource = path.join(root, "node_modules/root-pkg/stale.ts");
assert.equal(require("root-pkg").value, "root-ran", "the actual installed package entry must execute without publishing into its input tree");
require("./observe-installed-banner.cjs")(root);
assert.equal(require(staleSource).tool, "fresh tool.ts");
delete require.cache[require.resolve(staleSource)];
assert.equal(require(path.join(root, "src/runtime-corpus/stale-reader.cts")).observed, "fresh tool.ts");

// The existing project alias carries an excluded typed source importing an
// admitted source from the same graph. Its real lowering must not emit beside
// either source or into the configured public output directory.
const excludedSource = path.join(process.env.TTSC_E2E_PROJECT_ALIAS, "tools/runtime-excluded.ts");
assert.equal(fs.realpathSync.native(process.env.TTSC_E2E_PROJECT_ALIAS), fs.realpathSync.native(root));
assert.equal(require(excludedSource).observed, "cleared world");
assert.equal(fs.existsSync(path.join(root, "tools/runtime-excluded.js")), false);
assert.equal(fs.existsSync(path.join(root, "src/runtime-corpus/excluded-owner.js")), false);
