const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Two existing adapter residents retain their own actual lease/generation state.
// The separate seed exits without releasing, establishing the dead-owner edge.
const sessions = new Map();
function operation(input) {
  const { root, api, action } = input;
  let state = sessions.get(root);
  if (!state) {
    const { pluginBuildLock } = require(path.join(api, "pluginBuildLock.js"));
    state = { lock: pluginBuildLock(path.join(root, "entry")) };
    sessions.set(root, state);
  }
  const { lock } = state;
  // Keep the lease here, and answer with the generation that a reply can carry.
  const acquire = () => {
    const lease = lock.acquire();
    state.held = typeof lease === "string" ? undefined : lease;
    return typeof lease === "string" ? lease : { generation: lease.generation };
  };
  if (action === "seed") {
    const lease = acquire();
    assert.notEqual(state.held, undefined);
    return lease;
  }
  if (action === "capture") {
    const observed = lock.inspect();
    assert.equal(observed.state, "abandoned");
    state.captured = observed.generation;
    return observed;
  }
  if (action === "reclaim-acquire") {
    assert.ok(state.captured);
    const reclaimed = lock.reclaim(state.captured);
    return { reclaimed, lease: acquire(), current: lock.inspect() };
  }
  if (action === "publish") {
    assert.ok(state.held);
    fs.appendFileSync(path.join(root, "build.log"), "a\n");
    const binary = path.join(root, "plugin.bin");
    fs.writeFileSync(binary + ".tmp", "plugin\n");
    fs.renameSync(binary + ".tmp", binary);
    return { bytes: fs.readFileSync(binary, "utf8"), log: fs.readFileSync(path.join(root, "build.log"), "utf8") };
  }
  if (action === "reuse") return { built: false, bytes: fs.readFileSync(path.join(root, "plugin.bin"), "utf8") };
  if (action === "successor") {
    const lease = acquire();
    assert.notEqual(state.held, undefined);
    return { lease, current: lock.inspect() };
  }
  if (action === "finalize") {
    assert.ok(state.held);
    const released = lock.release(state.held);
    state.held = undefined;
    return { released, current: lock.inspect() };
  }
  throw new Error("unknown plugin lock transition " + action);
}
function close() {
  for (const state of sessions.values()) if (state.held) {
    state.lock.release(state.held);
    state.held = undefined;
  }
}
module.exports = { operation, close };
if (require.main === module) {
  const [root, api] = process.argv.slice(2);
  process.stdout.write(JSON.stringify(operation({ root, api, action: "seed" })) + "\n");
}
