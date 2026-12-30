import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MessageChannel } from "node:worker_threads";

import type { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { transformProjectInMemory } from "../../../../../packages/ttsc/src/compiler/internal/transformProjectInMemory";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { AuthoredHostProject } from "../../internal/AuthoredHostProject";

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
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole over real descriptors, sources and cache. The authored build reads the workspace the product composed and writes what it found as the binary.
 * @evidence contracts/testing.md#independent-expectations Entries, package names and their order are literals of the host contract.
 * @evidence contracts/testing.md#distinguishing-cases A linked transform, an executable with and without the capability, both, a declined omission, a warm load, a failed build, a library that is a program, and a passed and failed check.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredHostProject` answers Go and the descriptor runtime, and the resident host is answered here.
 */
export function test_plugin_load_builds_each_host_from_exactly_its_packages(): void {
  const project = new AuthoredHostProject();
  const { authored, go, root } = project;
  const file = (name: string): string => project.file(name);
  const load = (
    ...input: Parameters<AuthoredHostProject["load"]>
  ): ReturnType<AuthoredHostProject["load"]> => project.load(...input);
  // Only ttsc's own host has the ttsc module without an overlay.
  project.inspect = ({ entry }, workspace) =>
    assert.equal(
      fs
        .readFileSync(path.join(workspace, "go.work"), "utf8")
        .includes("replace github.com/samchon/ttsc/packages/ttsc v0.0.0 => "),
      entry !== "./cmd/utility-host",
      entry,
    );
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
  project.failing = {
    status: 1,
    stderr: "./main.go:3:1: undefined: missing\n",
  };
  assert.throws(() => load(["check", "host"]), /undefined: missing/);
  project.failing = undefined;
  assert.deepEqual(load(["check", "host"]).builds, [taking]);

  fs.writeFileSync(file("check/_linked/linked.go"), "package main\n");
  AuthoredGoTool.settle();
  assert.throws(
    () => load(["check", "host"]),
    /zz_linked_check inside host host" Go package ownership disagrees/,
  );
  assert.deepEqual(project.builds, []);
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
      project.builds = [];
      const answer = go.run(() =>
        transformProjectInMemory(
          {
            cacheDir: file("cache"),
            cwd: root,
            env: project.environment,
            plugins: project.entries(["check"]),
            tsconfig: file("tsconfig.json"),
          },
          { flag, port: port2 },
        ),
      );
      assert.deepEqual(
        project.builds,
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
}
