import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";

import type { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { transformProjectInMemory } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInMemory";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a plugin load builds each native host from exactly the packages it
 * must contain, and names for each plugin the binary that holds it.
 *
 * A package missing from a host loses its transform or its findings, one that
 * is in two reports them twice, and one in another order runs under a foreign
 * manifest entry, because the driver pairs both by position.
 *
 * 1. Load a check with each kind of transform. Compare every build's entry and
 *    packages in Go's initialization order, and each plugin's binary. Decline
 *    the omission of the check's own binary: both binaries stand already.
 * 2. Fail a build, and let Go see a program where a library is linked. No binary
 *    may come of either, and the next load builds again.
 * 3. Transform with the check alone, and compare the request to its host with the
 *    answer for each status.
 * 4. Count SDK observations, then edit the SDK in the caller's decision.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole over real descriptors, sources and cache. The authored build reads the workspace the product composed and writes what it found as the binary.
 * @evidence contracts/testing.md#independent-expectations Entries, package names and their order are literals of the host contract. Each finished key needs a fresh check. A later SDK edit changes the contributor's environment but cannot rewrite the host's key.
 * @evidence contracts/testing.md#distinguishing-cases A linked transform, an executable with and without the capability, both, a declined omission, a warm load, a failed build, a library that is a program, and a passed and failed check.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: Go, the descriptor runtime and the resident host are answered here.
 */
export function test_plugin_load_builds_each_host_from_exactly_its_packages(): void {
  const authored = "export const answer = 42;\n";
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["src/index.ts"]}',
      "src/index.ts": authored,
      "check/go.mod": "module example.com/check\n",
      "check/cmd/main.go": "package main\n",
      "check/_linked/linked.go": "package linked\n",
      "rules/rule.go": "package rules\n",
      "linked/go.mod": "module example.com/linked\n",
      "linked/plugin/transform.go": "package transform\n",
      "host/go.mod": "module example.com/host\n",
      "host/main.go": "package main\n",
      "plugins/check.cjs": "// check\n",
      "plugins/linked.cjs": "// linked\n",
      "plugins/host.cjs": "// host\n",
      "plugins/legacy.cjs": "// legacy\n",
      "plugins/absent.cjs": "// absent\n",
    }),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  fs.mkdirSync(file("node_modules"));
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    file("node_modules/typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const capabilities = { preservesCheckSources: true };
  const descriptors: Record<string, object> = {
    check: {
      stage: "check",
      source: file("check/cmd"),
      linkedCheckSource: file("check/_linked"),
      contributors: [{ name: "evidence", source: file("rules") }],
    },
    linked: { stage: "transform", source: file("linked/plugin"), capabilities },
    host: { stage: "transform", source: file("host"), capabilities },
    legacy: { stage: "transform", source: file("host") },
    absent: { stage: "transform", source: file("absent") },
  };
  const evaluator = new AuthoredDescriptorEvaluator((request) => {
    const name = path.basename(request, ".cjs");
    return { name, hostInputHashes: {}, ...descriptors[name] };
  });
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const node = go.authorNode();
  AuthoredGoTool.settle();

  // What Go builds: the entry, and the linked packages in the order of the
  // imports that initialize them.
  let builds: { entry: string; packages: string[] }[] = [];
  let failing: answerCommands.IReply | undefined;
  go.reply = (query) => {
    if (query.binary !== go.binary) return evaluator.answer(query);
    if (query.args[0] !== "build") return undefined;
    if (failing !== undefined) return failing;
    const entry = query.args.at(-1)!;
    const imports = path.join(query.cwd, entry, "ttsc_contributions.go");
    const build = {
      entry,
      packages: fs.existsSync(imports)
        ? [
            ...fs
              .readFileSync(imports, "utf8")
              .matchAll(/"[^"]*\/contrib\/(\w+)"/g),
          ].map(([, name]) => name!)
        : [],
    };
    for (const name of build.packages)
      assert.notEqual(
        fs
          .readdirSync(path.join(query.cwd, "contrib", name))
          .find((source) => source.endsWith(".go")),
        undefined,
        name,
      );
    // Only ttsc's own host has the ttsc module without an overlay.
    assert.equal(
      fs
        .readFileSync(path.join(query.cwd, "go.work"), "utf8")
        .includes("replace github.com/samchon/ttsc/packages/ttsc v0.0.0 => "),
      entry !== "./cmd/utility-host",
      entry,
    );
    builds.push(build);
    fs.writeFileSync(
      path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
      JSON.stringify(build),
    );
    return {};
  };
  const environment = {
    CGO_ENABLED: "0",
    GOENV: "off",
    GOFLAGS: undefined,
    GOTOOLCHAIN: "local",
    TTSC_CACHE_DIR: undefined,
    TTSC_GO_BINARY: go.binary,
    TTSC_NODE_BINARY: node,
    TTSC_TSGO_BINARY: undefined,
    TTSC_TSGO_SOURCE: undefined,
  };
  const entries = (names: readonly string[]) =>
    names.map((name) => ({ transform: `./plugins/${name}.cjs` }));
  const load = (
    names: readonly string[],
    skipStandaloneCheck: Parameters<
      typeof loadProjectPlugins
    >[0]["skipStandaloneCheck"] = true,
    checksOnly = false,
  ) => {
    builds = [];
    const loaded = go.run(() =>
      loadProjectPlugins({
        binary: "",
        cacheDir: file("cache"),
        checksOnly,
        cwd: root,
        entries: entries(names),
        env: SidecarEnvironment.merge(process.env, environment),
        skipStandaloneCheck,
        tsconfig: file("tsconfig.json"),
      }),
    );
    return {
      builds,
      plugins: Object.fromEntries(
        loaded.nativePlugins.map(({ binary, linkedCheck, name }) => [
          name,
          {
            // The binary says what Go built it from.
            built: JSON.parse(fs.readFileSync(binary, "utf8")) as object,
            linkedCheck,
          },
        ]),
      ),
      sources: Object.keys(loaded.pluginSources),
      states: loaded.pluginSources,
    };
  };
  const adapter = [
    "zz_linked_check",
    "zz_linked_check_contrib_000000_evidence",
  ];
  const own = { entry: "./cmd", packages: ["evidence"] };
  const bare = { entry: ".", packages: [] };
  const inside = (built: object) => ({ built, linkedCheck: true });
  const beside = (built: object) => ({ built, linkedCheck: undefined });

  // 1. Every population of hosts.
  const utility = {
    entry: "./cmd/utility-host",
    packages: ["linked_000001", ...adapter],
  };
  const shared = load(["check", "linked"]);
  assert.deepEqual(shared.builds, [utility]);
  assert.deepEqual(shared.plugins, {
    check: inside(utility),
    linked: beside(utility),
  });
  for (const source of ["check", "rules", "linked"])
    assert.ok(
      shared.sources.some(
        (directory) =>
          directory === file(source) ||
          directory.startsWith(file(source) + path.sep),
      ),
      `${source} must be proven by the load`,
    );

  const taking = { entry: ".", packages: adapter };
  const executable = load(["check", "host"]);
  assert.deepEqual(executable.builds, [taking]);
  assert.deepEqual(executable.plugins, {
    check: inside(taking),
    host: beside(taking),
  });
  const everything = { entry: ".", packages: ["linked_000001", ...adapter] };
  const both = load(["check", "linked", "host"]);
  assert.deepEqual(both.builds, [everything]);
  assert.deepEqual(both.plugins, {
    check: inside(everything),
    host: beside(everything),
    linked: beside(everything),
  });
  // A host that may change the sources leaves the check to its own binary.
  const legacy = load(["check", "legacy"]);
  assert.deepEqual(legacy.builds, [bare, own]);
  assert.deepEqual(legacy.plugins, {
    check: beside(own),
    legacy: beside(bare),
  });

  // A caller of checks alone takes nothing of a transform, not even one whose
  // source is gone, and the check keeps the binary it has elsewhere (#2493).
  assert.throws(() => load(["absent", "check"]), /absent/);
  const checks = load(["absent", "linked", "check", "host"], true, true);
  assert.deepEqual(checks.builds, []);
  assert.deepEqual(checks.plugins, { check: beside(own) });
  assert.deepEqual(
    checks.sources.filter((directory) =>
      ["linked", "host"].some((source) => directory.startsWith(file(source))),
    ),
    [],
  );
  assert.deepEqual(load(["linked", "host"], true, true).plugins, {});

  // An emitting build needs the check alone, while the host keeps it.
  const declined = load(["check", "host"], () => false);
  assert.deepEqual(declined.builds, [], "both binaries were built before");
  assert.deepEqual(declined.plugins, {
    check: inside(own),
    host: beside(taking),
  });

  // 2. Neither a failed build nor a program in place of a library is served.
  fs.writeFileSync(file("host/main.go"), "package main\n\n// edited\n");
  AuthoredGoTool.settle();
  failing = { status: 1, stderr: "./main.go:3:1: undefined: missing\n" };
  assert.throws(() => load(["check", "host"]), /undefined: missing/);
  failing = undefined;
  assert.deepEqual(load(["check", "host"]).builds, [taking]);

  fs.writeFileSync(file("check/_linked/linked.go"), "package main\n");
  AuthoredGoTool.settle();
  assert.throws(
    () => load(["check", "host"]),
    /zz_linked_check inside host host" Go package ownership disagrees/,
  );
  assert.deepEqual(builds, []);
  fs.writeFileSync(file("check/_linked/linked.go"), "package linked\n");
  AuthoredGoTool.settle();

  // 3. The check alone joins the utility host, which returns the source as
  // authored with the check's findings and status.
  for (const [status, category] of [
    [0, "warning"],
    [2, "error"],
  ] as const) {
    const calls: ResidentTransformServeHosts.ICall[] = [];
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(new SharedArrayBuffer(4));
    port2.postMessage = (call: ResidentTransformServeHosts.ICall) => {
      calls.push(call);
      port1.postMessage({
        status,
        stderr: "",
        stdout: JSON.stringify({
          diagnostics: [{ category, messageText: "from the host" }],
          typescript: { "src/index.ts": authored },
        }),
      });
      Atomics.store(flag, 0, 1);
    };
    try {
      builds = [];
      const answer = go.run(() =>
        transformProjectInMemory(
          {
            cacheDir: file("cache"),
            cwd: root,
            env: environment,
            plugins: entries(["check"]),
            tsconfig: file("tsconfig.json"),
          },
          { flag, port: port2 },
        ),
      );
      assert.deepEqual(
        builds,
        status === 0
          ? [{ entry: "./cmd/utility-host", packages: adapter }]
          : [],
      );
      assert.equal(calls.length, 1);
      const [call] = calls;
      for (const flag of ["--source-only", "--noEmit"])
        assert.ok(call!.args.includes(flag), flag);
      assert.equal(call!.env.TTSC_LINKED_CHECK_DIAGNOSTICS, "transform");
      const manifest = "--plugins-json=";
      for (const text of [
        call!.args
          .find((arg) => arg.startsWith(manifest))
          ?.slice(manifest.length),
        call!.env.TTSC_LINKED_PLUGINS_JSON,
      ])
        assert.deepEqual(
          (JSON.parse(text ?? "[]") as { name: string; stage: string }[]).map(
            ({ name, stage }) => [name, stage],
          ),
          [["check", "check"]],
        );
      assert.equal(answer.result.status, status);
      assert.deepEqual(answer.typescript, { "src/index.ts": authored });
      assert.deepEqual(
        answer.result.diagnostics.map(({ category, messageText }) => [
          category,
          messageText,
        ]),
        [[category, "from the host"]],
      );
    } finally {
      port1.close();
      port2.close();
    }
  }

  // 4. An SDK that is no ttsc package is proven file by file. An unchanged load
  // asks the disk for it once for all selections and once for each finished
  // key. The source report shares the final cache admission's observations.
  const population = 600;
  for (let index = 0; index < population; ++index)
    fs.writeFileSync(file(`sdk/src/runtime/unit${index}.go`), "package x\n");
  AuthoredGoTool.settle();
  for (const [names, keys] of [
    [["check", "host"], 1],
    [["check", "legacy"], 2],
  ] as const) {
    load(names);
    const start = PluginBuildEnvironmentWitness.observations();
    assert.deepEqual(load(names).builds, []);
    assert.equal(
      Math.floor(
        (PluginBuildEnvironmentWitness.observations() - start) / population,
      ),
      1 + keys,
      names.join(),
    );
  }

  // A callback ends that sharing even if it never runs Go (#3242).
  const before = load(["check", "host"]).states;
  const after = load(["check", "host"], () => {
    fs.appendFileSync(file("sdk/src/runtime/unit0.go"), "// edited\n");
    return true;
  }).states;
  assert.ok(before[file("rules")]);
  assert.ok(after[file("rules")]);
  assert.notEqual(after[file("rules")], before[file("rules")]);
  assert.ok(before[file("host")]);
  assert.equal(after[file("host")], before[file("host")]);
}
