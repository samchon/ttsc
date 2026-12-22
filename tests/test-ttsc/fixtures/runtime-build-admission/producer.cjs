// One run of a runtime build request, gated by files the test writes so it
// can hold the build or its publication open while another run starts.
const fs = require("node:fs");
const path = require("node:path");
const { RuntimeBuildCache } = require(process.env.CACHE_MODULE);
const root = process.env.ROOT;
const role = process.env.ROLE;
const mode = process.env.MODE;
// A failing build, as a project with a type error produces.
const fails = process.env.FAIL === "1";
// A store byte limit below the build's output, as an oversized project has.
const maxBytes =
  process.env.MAX_BYTES === undefined
    ? undefined
    : Number(process.env.MAX_BYTES);
const write = (name, value) => {
  const file = path.join(root, name);
  fs.writeFileSync(file + ".pending", JSON.stringify(value));
  fs.renameSync(file + ".pending", file);
};
const wait = (name) => {
  const deadline = Date.now() + 120000;
  while (!fs.existsSync(path.join(root, name))) {
    if (Date.now() > deadline) throw new Error("barrier timeout: " + name);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
};
const run = path.join(root, role);
const emitDir = path.join(run, "emit");
fs.mkdirSync(emitDir, { recursive: true });
const observed = (fresh) => ({ ...fresh, compilerObservations: { disk: {} } });
let publication;
let built = false;
const result = RuntimeBuildCache.run({
  directory: path.join(root, "store"),
  emitDir,
  maxBytes,
  capture: () => undefined,
  admit: () => true,
  identity: () => "shared",
  replay: (stored) =>
    stored.compilerObservations?.disk === undefined ? "disk" : undefined,
  record: observed,
  parked: () => ({}),
  recordParked: observed,
  defer:
    mode === "defer" || mode === "park"
      ? (deferred) => {
          publication = deferred;
        }
      : undefined,
  parkIn: mode === "parkIn" ? run : undefined,
  build: () => {
    built = true;
    write(role + "-building", true);
    wait(role + "-finish");
    if (fails)
      return { status: 1, diagnostics: [], stdout: "", stderr: "failed" };
    const output = path.join(emitDir, "main.js");
    fs.writeFileSync(output, "built by " + role);
    return {
      status: 0,
      diagnostics: [],
      stdout: "",
      stderr: "",
      emittedSources: { [output]: [path.join(root, "main.ts")] },
    };
  },
});
// The store returned; a deferred publication has not started.
write(role + "-returned", true);
const served = Object.keys(result.emittedSources ?? {})[0];
const text = served === undefined ? "" : fs.readFileSync(served, "utf8");
(async () => {
  if (mode === "park") publication?.park();
  else if (publication !== undefined) {
    wait(role + "-publish");
    for (;;) {
      const progress = publication.step();
      if (progress === true) break;
      if (progress !== false) await progress;
    }
  }
  write(role + "-result", { built, text, status: result.status });
})();
