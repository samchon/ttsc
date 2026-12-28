"use strict";
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { errorMonitor } = require("node:events");
const { promisify } = require("node:util");

const OpenWork = require("./OpenWorkRuntime.cjs");

const WRITER_LIMIT = 256 * 1024 * 1024;
const PAYLOAD_LIMIT = 64 * 1024 * 1024;
const { sink, begin, record } = createWriter("TTSC_E2E_TRACE");
const { begin: beginUnit, record: recordUnit } = createWriter("TTSC_UNIT_TRACE");

/**
 * Observes test-owned child primitives without replacing Node's exports.
 * Calls retain their original arguments, returned child/results, IO and errors.
 * Disabled tracing performs no file IO; enabled writes belong to the external
 * coordinator root and failures never replace the observed operation's result.
 * Each command is recorded as open work until it ends, so a hang names it.
 *
 * @evidence contracts/common.md#principled-implementation Supported original child primitives execute once; opt-in side-channel events never manufacture process success or alter captured output.
 * @evidence contracts/common.md#clear-and-simple-design One test-only runtime owns event encoding and adapters, including embedded fixture consumers. The unit receipt writer has its own opt-in and state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No foreign export is patched and missing PID/events are not replaced with expected process counts.
 * @evidence contracts/common.md#meaningful-documentation Documents original result/error preservation, IO opt-in and the coordinator-owned output lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation Node native child/path operations retain caller shell, environment and platform options; PID evidence does not certify arbitrary descendants.
 * @evidence contracts/performance.md#efficient-algorithms Each event serializes its actual fields once. Before direct absolute-file calls, selected-file hashing reads at most512MiB in64KiB chunks; repeated starts reobserve bytes rather than trusting metadata-only reuse. Synchronous append IO, byte hashing and raw capture are disclosed opt-in overhead.
 * @evidence contracts/performance.md#reuse-equivalent-work Each writer shares its nonce and sequence for its active root. A product trace root change cannot reset a unit receipt identity. Process outcomes and captured values are never reused.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each append/capture is synchronously closed; writer output is capped at256MiB and payloads at64MiB, with coordinator-owned retention after joins.
 */
const E2eProcessTraceRuntime = {
  spawn(...args) { return observeChild("spawn", args); },
  fork(...args) { return observeChild("fork", args); },
  execFile(...args) { return observeChild("execFile", args); },
  exec(...args) { return observeChild("exec", args); },
  spawnSync(...args) { return nameSync(args, () => observeSync(args)); },
  execFileSync(file, args, options) {
    if (!process.env.TTSC_E2E_TRACE)
      return nameSync(arguments, () => Reflect.apply(cp.execFileSync, cp, arguments));
    // These test callers provide the ordinary file/argv/options form.
    if (!Array.isArray(args)) { options = args; args = []; }
    options = options ?? {};
    const result = E2eProcessTraceRuntime.spawnSync(file, args, options);
    if (!options.stdio && result.stderr) process.stderr.write(result.stderr);
    throwExecFailure(result, [options.argv0 || file, ...args].join(" "));
    return result.stdout;
  },
  execSync(command, options) {
    if (!process.env.TTSC_E2E_TRACE)
      return nameSync(arguments, () => Reflect.apply(cp.execSync, cp, arguments));
    const selected = { ...options, shell: typeof options?.shell === "string" ? options.shell : true };
    const result = E2eProcessTraceRuntime.spawnSync(command, selected);
    if (!selected.stdio && result.stderr) process.stderr.write(result.stderr);
    throwExecFailure(result, command);
    return result.stdout;
  },
  begin,
  record,
  unitReceipts: { begin: beginUnit, record: recordUnit },
  capture,
};
module.exports = E2eProcessTraceRuntime;

for (const kind of ["exec", "execFile"]) {
  Object.defineProperty(E2eProcessTraceRuntime[kind], promisify.custom, {
    value: function (...args) {
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      promise.child = E2eProcessTraceRuntime[kind](...args, (error, stdout, stderr) => {
        if (error) { error.stdout = stdout; error.stderr = stderr; reject(error); }
        else resolve({ stdout, stderr });
      });
      return promise;
    },
  });
}

/** Gives each opt-in its own active root, sequence and bounded append budget. */
function createWriter(marker) {
  let state;

  function sink() {
    const root = process.env[marker];
    if (!root || !path.isAbsolute(root)) return undefined;
    if (state?.root === root) return state;
    try {
      if (!fs.statSync(root).isDirectory()) return undefined;
      const instance = crypto.randomUUID();
      state = { root, instance, sequence: 0, ordinal: 0, bytes: 0,
        file: path.join(root, `${process.pid}-${instance}.jsonl`) };
      record("writer-identity", `${instance}:0`, {
        pid: process.pid, argv: process.argv, cwd: null,
        data: { runtime: "node", runtimeVersion: process.version,
          helperEntry: __filename, executable: process.execPath,
          cwdObservation: "not-queried" },
      });
      return state;
    } catch { return undefined; }
  }

  function begin() {
    const owner = sink();
    return owner ? `${owner.instance}:${++owner.ordinal}` : undefined;
  }

  function record(event, invocation, fields = {}) {
    const owner = sink();
    if (!owner || !invocation) return;
    try {
      if (typeof invocation !== "string" || !invocation.startsWith(owner.instance + ":"))
        throw new Error("trace invocation belongs to another writer instance");
      const bytes = Buffer.from(JSON.stringify({ ...fields, schema: 1, event,
        writerPid: process.pid, instance: owner.instance,
        sequence: ++owner.sequence, at: new Date().toISOString(), invocation }) + "\n");
      if (owner.bytes + bytes.length > WRITER_LIMIT) throw new Error("trace writer budget exceeded");
      fs.appendFileSync(owner.file, bytes);
      owner.bytes += bytes.length;
    } catch (error) { integrity(owner, error); }
  }

  return { sink, begin, record };
}

/** Retains exact already-observed bytes, never a reconstructed reply. */
function capture(invocation, label, bytes) {
  const owner = sink();
  if (!owner || !invocation) return undefined;
  let observedBytes;
  try { observedBytes = Buffer.byteLength(bytes); }
  catch (error) { integrity(owner, error); return { capture: "IO-failed" }; }
  if (observedBytes > PAYLOAD_LIMIT || owner.bytes + observedBytes > WRITER_LIMIT) {
    integrity(owner, new Error("trace payload budget exceeded"));
    return { capture: "too-large", observedBytes };
  }
  const ordinal = invocation.slice(invocation.lastIndexOf(":") + 1);
  if (!invocation.startsWith(owner.instance + ":") || !/^\d+$/.test(ordinal) || !/^[a-z0-9-]+$/i.test(label)) {
    integrity(owner, new Error("invalid trace payload identity"));
    return { capture: "IO-failed", observedBytes };
  }
  const relativePath = `${process.pid}-${owner.instance}-${ordinal}-${label}.bin`;
  try {
    fs.writeFileSync(path.join(owner.root, relativePath), bytes, { flag: "wx" });
    owner.bytes += observedBytes;
    return { capture: "complete", observedBytes, relativePath };
  } catch (error) {
    integrity(owner, error);
    return { capture: "IO-failed", observedBytes };
  }
}

/** Leaves bounded integrity evidence; an unwritable sink remains missing data. */
function integrity(owner, error) {
  try {
    fs.writeFileSync(`${owner.file}.integrity`, String(error?.message ?? error).slice(0, 4096));
  } catch {}
}

/** Describes selected primitive arguments without resolving a new executable. */
function selection(kind, args) {
  const options = (Array.isArray(args[1]) ? args[2] : args[1]) ?? {};
  return { argv: [String(args[0]), ...(Array.isArray(args[1]) ? args[1] : [])],
    cwd: options.cwd === undefined ? null : String(options.cwd),
    data: { primitive: kind, cwdInherited: options.cwd === undefined,
      argvObservation: "requested-call-arguments", shell: options.shell ?? false } };
}

/**
 * Retains requested-file bytes before cleanup can remove a cold-built artifact.
 * This is a file observation, not proof of the OS-loaded image or interpreter.
 * Shell/PATH selection is not guessed, and absent negative inputs stay absent.
 * Reads close before the original call; observer failure cannot replace it.
 */
function observeSelectedFile(kind, args, invocation, selected) {
  if (!invocation) return;
  const shell = kind === "exec" || selected?.data?.shell;
  const data = { primitive: kind, binding: "requested-file-before-call", imageLoadedCertified: false };
  let requested;
  try {
    const options = (Array.isArray(args[1]) ? args[2] : args[1]) ?? {};
    requested = kind === "fork" ? (options.execPath ?? process.execPath) : args[0];
  } catch (error) {
    const owner = sink();
    if (owner) integrity(owner, error);
    record("selected-file-observation", invocation, { pid: null,
      data: { ...data, outcome: "failed", error: String(error) } });
    return;
  }
  if (shell || typeof requested !== "string" || !path.isAbsolute(requested)) {
    record("selected-file-observation", invocation, { pid: null,
      data: { ...data, outcome: "unobserved", reason: shell ? "shell-selection" : "relative-or-nonstring-command" } });
    return;
  }
  let descriptor;
  let observation;
  try {
    const realPath = fs.realpathSync.native(requested);
    descriptor = fs.openSync(realPath, "r");
    const before = fs.fstatSync(descriptor, { bigint: true });
    if (!before.isFile()) throw new Error("Selected process file is not regular");
    if (before.size > 512n * 1024n * 1024n) throw new Error("Selected process file exceeds512MiB observation limit");
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const digest = crypto.createHash("sha256");
    let observedBytes = 0;
    for (;;) {
      const read = fs.readSync(descriptor, chunk, 0, chunk.length, null);
      if (read === 0) break;
      observedBytes += read;
      if (observedBytes > 512 * 1024 * 1024) throw new Error("Selected process file grew beyond observation limit");
      digest.update(chunk.subarray(0, read));
    }
    const after = fs.fstatSync(descriptor, { bigint: true });
    const identityBefore = { dev: String(before.dev), ino: String(before.ino), size: String(before.size),
      mode: String(before.mode), mtimeNs: String(before.mtimeNs), ctimeNs: String(before.ctimeNs) };
    const identityAfter = { dev: String(after.dev), ino: String(after.ino), size: String(after.size),
      mode: String(after.mode), mtimeNs: String(after.mtimeNs), ctimeNs: String(after.ctimeNs) };
    const pathAfter = fs.statSync(realPath, { bigint: true });
    const identityAtPathAfter = { dev: String(pathAfter.dev), ino: String(pathAfter.ino), size: String(pathAfter.size),
      mode: String(pathAfter.mode), mtimeNs: String(pathAfter.mtimeNs), ctimeNs: String(pathAfter.ctimeNs) };
    if (!after.isFile() || JSON.stringify(identityBefore) !== JSON.stringify(identityAfter) ||
        !pathAfter.isFile() || JSON.stringify(identityAfter) !== JSON.stringify(identityAtPathAfter) ||
        BigInt(observedBytes) !== after.size || fs.realpathSync.native(requested) !== realPath)
      throw new Error("Selected process file changed during observation");
    observation = { ...data, outcome: "complete", requestedPath: requested, realPath, observedBytes,
      sha256: digest.digest("hex"), identityBefore, identityAfter, identityAtPathAfter };
  } catch (error) {
    observation = { ...data, requestedPath: requested,
      outcome: descriptor === undefined && (error?.code === "ENOENT" || error?.code === "ENOTDIR") ? "absent" : "failed",
      error: String(error) };
    if (observation.outcome === "failed") {
      const owner = sink();
      if (owner) integrity(owner, error);
    }
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); }
      catch (error) {
        observation = { ...data, requestedPath: requested, outcome: "failed", error: String(error) };
        const owner = sink();
        if (owner) integrity(owner, error);
      }
    }
  }
  record("selected-file-observation", invocation, { pid: null, data: observation });
}

/** Preserves synchronous results; PID is observed only from the actual return. */
function observeSync(args) {
  if (!process.env.TTSC_E2E_TRACE) return Reflect.apply(cp.spawnSync, cp, args);
  const invocation = begin();
  const selected = invocation ? selection("spawnSync", args) : undefined;
  observeSelectedFile("spawnSync", args, invocation, selected);
  const startLowerBound = new Date().toISOString();
  record("process-attempt", invocation, { ...selected, pid: null, startLowerBound });
  let result;
  try { result = Reflect.apply(cp.spawnSync, cp, args); }
  catch (error) {
    record("process-result", invocation, { ...selected, pid: null, started: false,
      startLowerBound, startUpperBound: new Date().toISOString(), error: String(error) });
    throw error;
  }
  record("process-result", invocation, { ...selected, pid: result.pid || null,
    started: result.pid > 0, exitObserved: result.status !== null || result.signal !== null,
    startLowerBound, startUpperBound: new Date().toISOString(),
    status: result.status, signal: result.signal, error: result.error?.message });
  return result;
}

/** Records a synchronous command as open work while it runs. */
function nameSync(args, run) {
  const ended = OpenWork.begin(OpenWork.command(args));
  try { return run(); }
  finally { ended(); }
}

/** Records a child as open work until its streams have closed. */
function observeChild(kind, args) {
  const child = observeStart(kind, args);
  child.once("close", OpenWork.begin(OpenWork.command(args)));
  return child;
}

/** Adds supported listeners to the same returned child, without changing IO. */
function observeStart(kind, args) {
  if (!process.env.TTSC_E2E_TRACE) return Reflect.apply(cp[kind], cp, args);
  const invocation = begin();
  const selected = invocation ? selection(kind, args) : undefined;
  observeSelectedFile(kind, args, invocation, selected);
  const startLowerBound = new Date().toISOString();
  record("process-attempt", invocation, { ...selected, pid: null, startLowerBound });
  let child;
  try { child = Reflect.apply(cp[kind], cp, args); }
  catch (error) {
    record("process-result", invocation, { ...selected, pid: null, started: false,
      startLowerBound, startUpperBound: new Date().toISOString(), error: String(error) });
    throw error;
  }
  if (invocation) {
    child.once("spawn", () => record("process-start", invocation, { ...selected,
      argv: child.spawnargs, data: { ...selected.data, argvObservation: "actual-child-spawnargs" },
      pid: child.pid, startLowerBound, startUpperBound: new Date().toISOString() }));
    child.once("exit", (status, signal) => record("process-exit", invocation, {
      pid: child.pid ?? null, status, signal }));
    child.once("close", (status, signal) => record("process-close", invocation, {
      pid: child.pid ?? null, status, signal }));
    child.once(errorMonitor, (error) => record("process-result", invocation, {
      pid: child.pid ?? null, error: String(error), started: child.pid > 0 }));
    // errorMonitor observes without suppressing an original unhandled error.
  }
  return child;
}

/** Mirrors the exec adapters' actual result-enriched throw contract. */
function throwExecFailure(result, command) {
  if (result.error) throw Object.assign(result.error, result);
  if (result.status !== 0) {
    const message = `Command failed: ${command}${result.stderr?.length ? `\n${result.stderr.toString()}` : ""}`;
    throw Object.assign(new Error(message), result);
  }
}
