const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { promisify } = require("node:util");

const mode = process.argv[2];
const input = JSON.parse(process.argv[3]);

async function configure() {
  const { root, helper, runLog, source, configEntry, fingerprintEntry, upstream } =
    input;
  const { withTtsc } = require(configEntry);
  const { computeProjectFingerprint, readSnapshotState } = require(fingerprintEntry);
  const execFile = promisify(require(input.traceRuntime).execFile);
  const start = performance.now();
  const config = {
    projectRoot: root,
    transformer: { babelTransformerPath: path.relative(root, upstream) },
  };
  const options = { exclude: ["ignored.ts"] };
  const transformer = withTtsc(config, options).transformer.babelTransformerPath;
  assert.notEqual(fs.realpathSync(transformer), fs.realpathSync(upstream));
  const cache = require(transformer);
  const coldKey = cache.getCacheKey({ projectRoot: root });
  assert.match(coldKey, /^[a-f0-9]{64}$/);
  assert.equal(cache.getCacheKey({ projectRoot: root }), coldKey);
  // This process keeps the options of its first start, so a later start's
  // static fingerprint is asked for directly.
  const fingerprint = () =>
    computeProjectFingerprint({ projectRoot: root, staticKey: true });
  const cold = fingerprint();
  assert.match(cold, /^[a-f0-9]{64}$/);

  // Metro starts its workers through jest-worker, which numbers each of them in
  // its environment (samchon/ttsc#2819).
  const run = async (workerMode, number = 1) => {
    const { stdout } = await execFile(
      process.execPath,
      [__filename, workerMode, JSON.stringify({ root, helper, transformer, source })],
      {
        cwd: root,
        env: { ...process.env, JEST_WORKER_ID: String(number) },
        windowsHide: true,
      },
    );
    return JSON.parse(stdout);
  };
  const coldStart = performance.now();
  const admitted = await Promise.allSettled([run("cold", 1), run("cold", 2)]);
  const failures = admitted.filter(({ status }) => status === "rejected");
  if (failures.length) {
    throw new AggregateError(failures.map(({ reason }) => reason), "Metro workers");
  }
  const first = admitted.map(({ value }) => value);
  assert.notEqual(first[0].pid, first[1].pid);
  for (const { output } of first) assert.match(output, /PLUGIN:FIRST/);
  assert.equal(fs.readFileSync(runLog).length, 1);
  const coldWorkersMs = performance.now() - coldStart;

  const editStart = performance.now();
  withTtsc(config, options);
  assert.deepEqual(
    readSnapshotState(root)?.files,
    [],
    "a worker leaves its inputs to the result's own evidence",
  );
  assert.equal(fingerprint(), cold, "what the workers recorded moves no key");
  fs.writeFileSync(helper, "second\n");
  assert.equal(fingerprint(), cold, "an external edit moves no other module");

  const repaired = await run("edit-and-repair");
  assert.match(repaired.edited, /PLUGIN:SECOND/);
  assert.match(repaired.recovered, /PLUGIN:RECOVERED/);
  assert.equal(fs.readFileSync(runLog).length, 3);
  console.log("Metro worker session", JSON.stringify({
    workers: 3,
    successfulCompiles: 3,
    coldWorkersMs,
    editAndRepairMs: performance.now() - editStart,
    elapsedMs: performance.now() - start,
  }));
}

async function transform() {
  const { root, helper, transformer, source } = input;
  const { transform: deliver } = require(transformer);
  const options = { projectRoot: root };
  const plugins = ["test-upstream-plugin-token"];
  const entry = { filename: "src/main.ts", options, plugins, src: source };
  const output = async () => {
    const { ast } = await deliver(entry);
    assert.equal(ast.__fakeUpstream, true);
    assert.equal(ast.filename, "src/main.ts");
    assert.deepEqual(ast.options, options);
    assert.deepEqual(ast.plugins, plugins);
    assert.doesNotMatch(ast.src, /goUpper/);
    return ast.src;
  };
  const first = await output();
  if (mode === "cold") return { pid: process.pid, output: first };

  assert.match(first, /PLUGIN:SECOND/);
  const original = "export const unchanged: number = 1;\n";
  const { ast } = await deliver({ filename: "ignored.ts", options, plugins, src: original });
  assert.equal(ast.__fakeUpstream, true);
  assert.equal(ast.filename, "ignored.ts");
  assert.deepEqual(ast.options, options);
  assert.deepEqual(ast.plugins, plugins);
  assert.equal(ast.src, original);
  fs.unlinkSync(helper);
  await assert.rejects(output, /metro-worker-helper\.txt/);
  fs.writeFileSync(helper, "recovered\n");
  return { edited: first, recovered: await output() };
}

(mode === "config" ? configure() : transform().then((output) => {
  process.stdout.write(JSON.stringify(output));
})).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
