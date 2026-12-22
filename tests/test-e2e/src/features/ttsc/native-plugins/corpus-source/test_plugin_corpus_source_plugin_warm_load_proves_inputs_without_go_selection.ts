import { TestProject } from "@ttsc/testing";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { ProjectFixtures } from "../../../../internal/ttsc/internal/ProjectFixtures";
import { SHARED_GO_BUILD_CACHE_DIR } from "../../../../internal/ttsc/internal/plugin-cache";
import {
  assert,
  copyDirectory,
  fs,
  goPath,
  path,
  spawn,
  ttscBin,
  workspaceRoot,
} from "../../../../internal/ttsc/internal/plugin-corpus";

/**
 * Verifies the warm-load budget of a cached nested source plugin: an unchanged
 * launch proves its inputs from the plugin cache's records and runs no Go
 * package selection, no source copy and no runtime re-probe.
 *
 * WARNING (#1721, #1722, #1723): this is the regression guard for a class that
 * was fixed and then regressed across patches. A warm typia launch once took 27
 * s on Windows while the native build took 0.28 s, because every process re-ran
 * `go list` twice, copied the plugin module twice and re-read the plugin
 * sources, the ttsc overlay, the whole GOROOT and the Node executable. Each
 * earlier fix only memoized inside one process, and a launch is one process. If
 * this case fails, a launch is paying for unchanged inputs again.
 *
 * 1. Copy the project and a nested Go transformer module into it, settle the
 *    sources' stamps, and build cold.
 * 2. Build again under a private `TTSC_E2E_TRACE` and assert the budget: no Go
 *    tool at all, neither `go list`, `go work`, `go env` nor `go version`, no
 *    runtime probe, the package selection answered from its record, and on
 *    every device the launch mints a clock reference on no executable streamed,
 *    every content identity reused and the build environment answered from its
 *    record.
 * 3. Edit the transformer's Go source and build again: the binary is rebuilt and
 *    Go selection observes the edited module.
 *
 * @evidence contracts/testing.md#behavioral-verification Real `ttsc` builds run cold, warm and after an edit; the warm trace's process attempts and identity/answer observations are the asserted behavior, alongside build status, the cold-build log and the rebuilt binary after the edit.
 * @evidence contracts/testing.md#independent-expectations The budget follows from the contract that unchanged inputs are proven from records: Go selection, Go environment readings and runtime probing are absent by construction, and each identity outcome and executable stream follows from its subject's device: reused without a stream on the temporary or cache device the launch references, read elsewhere. The edit's expectation, a rebuild with a fresh `go list`, follows from content keying.
 * @evidence contracts/testing.md#distinguishing-cases Owns the unchanged warm launch (no selection, no probe, referenced identities reused) against the edited launch (rebuild and fresh selection). Unit cases own the per-input invalidation matrix of each record family.
 * @evidence contracts/testing.md#execution-ownership The runtime batch invokes this named scenario after its native frontdoors; its body owns the three CLI launches and reads the trace it requested.
 * @evidence contracts/e2e.md#necessary-boundary Cross-process reuse exists only between real launches: a unit cannot show that a new process reads no bytes and starts no Go selection.
 * @evidence contracts/e2e.md#shared-execution The suite Go object cache is shared; the plugin cache, identities and answers start absent in this private project so the cold launch records exactly what the warm one reuses, and the edited launch mutates its own source, which the shared batch workspace forbids. This is one independent cold build and one rebuild.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The project is copied outside the checkout, so its default cache is its own and starts absent in every run; the copied transformer module and the private trace directory belong to this case too; NODE_OPTIONS is emptied so runtime records are eligible; sources are settled to a past stamp so the separable-stamp rule can hold. Each launch finishes before the next starts.
 * @evidence contracts/e2e.md#preserved-coverage New coverage; no existing assertion moved here.
 */
export function test_plugin_corpus_source_plugin_warm_load_proves_inputs_without_go_selection(): void {
  const root = ProjectFixtures.copyStandalone("go-source-plugin");
  const transformer = path.join(root, "go-transformer");
  copyDirectory(
    path.join(workspaceRoot, "packages", "ttsc", "test", "go-transformer"),
    transformer,
  );
  fs.writeFileSync(
    path.join(root, "plugin.cjs"),
    `const path = require("node:path");
module.exports = (context) => ({
  name: "go-source-plugin",
  source: path.resolve(context.dirname, "go-transformer", "cmd", "ttsc-go-transformer"),
  hostInputHashes: {},
});
`,
  );
  fs.mkdirSync(path.join(root, "node_modules"));
  const past = new Date(Date.now() - 3_600_000);
  const settle = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const location = path.join(directory, entry.name);
      if (entry.isDirectory()) settle(location);
      else fs.utimesSync(location, past, past);
    }
  };
  settle(transformer);
  const env = {
    PATH: goPath(),
    NODE_OPTIONS: "",
    TTSC_CACHE_DIR: "",
    TTSC_GO_CACHE_DIR: SHARED_GO_BUILD_CACHE_DIR,
  };
  const sink = process.env.TTSC_E2E_TRACE;
  const build = (trace?: string) => {
    const result = spawn(ttscBin, ["--cwd", root, "--emit"], {
      cwd: root,
      env: trace === undefined ? env : { ...env, TTSC_E2E_TRACE: trace },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const traced = (label: string) => {
    const trace = TestProject.tmpdir(
      `ttsc-warm-load-${label}-`,
      sink !== undefined && path.isAbsolute(sink) ? sink : undefined,
    );
    const result = build(trace);
    return { result, events: readTrace(trace) };
  };

  const cold = build();
  assert.match(cold.stderr, /building source plugin "go-source-plugin"/);

  const warm = traced("warm");
  assert.doesNotMatch(warm.result.stderr, /building source plugin/);
  const goCommands = warm.events
    .filter((event) => event.event === "process-attempt")
    .map((event) => event.argv ?? [])
    .filter((argv) => /^go(\.exe)?$/i.test(path.basename(argv[0] ?? "")))
    .map((argv) => argv[1]);
  // `go env` and `go version` read the toolchain, the file `go env -w` writes
  // and GOROOT, which the records' witnesses prove unchanged (samchon/ttsc#1852).
  assert.deepEqual(goCommands, [], "a warm load must not run any Go tool");
  const phases = warm.events
    .filter((event) => event.event === "capability-resolution")
    .map((event) => event.data ?? {});
  assert.equal(
    warm.events.some(
      (event) =>
        event.event === "process-attempt" &&
        event.data?.origin === "runtime-capability-probe",
    ),
    false,
    "a warm load must not re-probe its runtime",
  );
  // A launch mints clock references on the cache root's device and the system
  // temporary directory's device only; anything on another device is read by
  // contract. A Windows runner puts its checkout, and with it the bundled
  // GOROOT and the ttsc overlay, on D: and Node on C:, and its E2E temporary
  // directory on either drive.
  const referenced = new Set([
    fs.statSync(systemTempOutsideProject(root)).dev,
    fs.statSync(root).dev,
  ]);
  assert.deepEqual(
    phases
      .filter((data) => data.phase === "runtime-executable-identity-observed")
      .map((data) => String(data.physicalPath))
      .filter((file) => referenced.has(fs.statSync(file).dev)),
    [],
    "a warm load must not stream a runtime executable on a referenced device",
  );
  const identities = phases.filter(
    (data) => data.phase === "plugin-content-identity",
  );
  // The recorded reading's witness covers GOROOT, so a warm load walks none.
  assert.ok(
    phases.some(
      (data) =>
        data.phase === "plugin-load-answer" &&
        data.kind === "plugin-build-environment" &&
        data.outcome === "reused",
    ),
    "the build environment is answered from its record",
  );
  assert.ok(
    identities.some((data) => data.kind === "plugin-source"),
    "the plugin source identity is proven",
  );
  assert.deepEqual(
    identities
      .map((data) => `${data.kind} ${data.outcome} ${data.subject}`)
      .sort(),
    identities
      .map(
        (data) =>
          `${data.kind} ${
            referenced.has(fs.statSync(String(data.subject)).dev)
              ? "reused"
              : "read"
          } ${data.subject}`,
      )
      .sort(),
    "every content identity on a referenced device is reused",
  );
  assert.ok(
    identities.some(
      (data) => data.kind === "plugin-source" && data.outcome === "reused",
    ),
    "the plugin source in the project is reused",
  );
  assert.ok(
    phases.some(
      (data) =>
        data.phase === "plugin-load-answer" &&
        data.kind === "go-package-selection" &&
        data.outcome === "reused",
    ),
    "the package selection is answered from its record",
  );

  const source = path.join(transformer, "transformer", "transformer.go");
  fs.appendFileSync(source, "\n// edited after the warm launch\n");
  const edited = traced("edited");
  assert.match(
    edited.result.stderr,
    /building source plugin "go-source-plugin"/,
  );
  assert.ok(
    edited.events.some(
      (event) =>
        event.event === "process-attempt" &&
        /^go(\.exe)?$/i.test(path.basename(event.argv?.[0] ?? "")) &&
        event.argv?.[1] === "list",
    ),
    "an edited module is selected by Go again",
  );
}

interface ITraceEvent {
  event: string;
  argv?: string[];
  data?: Record<string, unknown>;
}

function readTrace(directory: string): ITraceEvent[] {
  return fs
    .readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) =>
      fs
        .readFileSync(path.join(directory, name), "utf8")
        .split("\n")
        .filter((line) => line.length !== 0)
        .map((line) => JSON.parse(line) as ITraceEvent),
    );
}
