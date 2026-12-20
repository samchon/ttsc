import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { stringify } from "yaml";

import { CompilerArchives } from "../../../utils/src/CompilerArchives";
import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { pnpmInvocation } from "./pnpmInvocation";

/** Owns the packed SDK preparation shared across boundary cells. */
export namespace InstalledSdk {
  /**
   * Why the Evidence backend case is skipped: its generated workspace installs
   * released @nestia/core, whose native code requires a typia native module
   * that cannot compile against the TypeScript 7.1.2 target until nestia adopts
   * TypeScript 7.1.
   */
  export const NESTIA_SUSPENSION =
    "The Evidence backend waits for @nestia/core on TypeScript 7.1";

  export function prepare(
    consumer: string,
    repository: string,
    retain: (reason: string) => void = () => {},
  ) {
    const target = `${process.platform}-${process.arch}`;
    const suffix = process.platform === "win32" ? ".exe" : "";
    const counts = { packs: 0, installs: 0 };
    const pnpm = (args: string[], cwd: string): void => {
      const invocation = pnpmInvocation(args);
      E2eProcessTrace.execFileSync(invocation.binary, invocation.args, {
        cwd,
        stdio: args[0] === "pack" ? ["ignore", "ignore", "inherit"] : "inherit",
      });
      if (args[0] === "pack") ++counts.packs;
      if (args[0] === "install") ++counts.installs;
    };
    const overrides = {
      [`@ttsc/${target}`]: `file:./ttsc-${target}.tgz`,
      [`@ttsc/graph-${target}`]: `file:./graph-${target}.tgz`,
    };
    const ignoredOptionalDependencies = ["ttsc", "graph"].flatMap((name) => {
      const manifest = JSON.parse(
        fs.readFileSync(
          path.join(repository, "packages", name, "package.json"),
          "utf8",
        ),
      ) as { optionalDependencies?: Record<string, string> };
      return Object.keys(manifest.optionalDependencies ?? {}).filter(
        (dependency) =>
          /^@ttsc\/(?:graph-)?(?:darwin|linux|win32)-[^-]+$/.test(dependency) &&
          !Object.hasOwn(overrides, dependency),
      );
    });
    const archives = CompilerArchives.create({
      repository,
      output: consumer,
      directories: ["packages/ttsc", `packages/ttsc-${target}`],
      produce: (directory, archive) =>
        pnpm(["pack", "--out", archive], path.join(repository, directory)),
      retain,
    });
    for (const name of ["graph", `graph-${target}`])
      pnpm(
        ["pack", "--out", path.join(consumer, `${name}.tgz`)],
        path.join(repository, "packages", name),
      );
    fs.writeFileSync(
      path.join(consumer, "pnpm-workspace.yaml"),
      stringify({ overrides, ignoredOptionalDependencies }),
    );
    fs.writeFileSync(
      path.join(consumer, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: {
          ttsc: "file:./ttsc.tgz",
          ...overrides,
          "@ttsc/graph": "file:./graph.tgz",
          typescript: "7.1.2",
        },
      }),
    );
    const loan = archives.borrow();
    try {
      pnpm(["install", "--ignore-scripts", "--no-frozen-lockfile"], consumer);
    } finally {
      loan.release();
    }

    const root = fs.realpathSync.native(consumer);
    const parent = fs.realpathSync.native(os.tmpdir());
    const parentIdentity = (value: string): string =>
      process.platform === "win32" ? value.toLowerCase() : value;
    assert.equal(parentIdentity(path.dirname(root)), parentIdentity(parent));
    assert(path.basename(root).startsWith("ttsc-cli-smoke-"));
    const requireInstalled = createRequire(path.join(root, "package.json"));
    const sdk = packageRoot(requireInstalled, root, "ttsc");
    const graph = packageRoot(requireInstalled, root, "@ttsc/graph");
    const platform = packageRoot(requireInstalled, root, `@ttsc/${target}`);
    const graphPlatform = packageRoot(
      requireInstalled,
      root,
      `@ttsc/graph-${target}`,
    );
    const fromSdk = createRequire(path.join(sdk, "package.json"));
    const installedGraph = requireInstalled(
      "@ttsc/graph",
    ) as typeof import("@ttsc/graph");
    const installedTtsc = path.join(sdk, "lib", "launcher", "ttsc.js");
    const installedTtsx = path.join(sdk, "lib", "launcher", "ttsx.js");
    const installedServer = path.join(sdk, "lib", "launcher", "ttscserver.js");
    for (const launcher of [installedTtsc, installedTtsx, installedServer])
      assert.ok(
        fs.statSync(launcher).isFile(),
        `Missing installed launcher: ${launcher}`,
      );
    requireInstalled.resolve("ttsc/register");
    return {
      root,
      archives,
      target,
      suffix,
      sdk,
      graph,
      platform,
      graphPlatform,
      repository,
      counts,
      pnpm,
      fromSdk,
      requireInstalled,
      installedGraph,
      installedTtsc,
      installedTtsx,
      installedServer,
    };
  }

  export type Workspace = ReturnType<typeof prepare>;

  export function verifyDefaultBinaries(input: Workspace) {
    const relativeTtsc = `bin/ttsc${input.suffix}`;
    const relativeServer = `bin/ttscserver${input.suffix}`;
    const relativeGo = `bin/go/bin/go${input.suffix}`;
    const producer = path.join(
      input.repository,
      "packages",
      `ttsc-${input.target}`,
    );
    return [
      verifyBinary(
        "ttsc",
        input.fromSdk("ttsc/binary").resolveBinary({ env: {} }),
        path.join(input.platform, relativeTtsc),
        path.join(producer, relativeTtsc),
      ),
      verifyBinary(
        "ttscserver",
        input
          .fromSdk(
            path.join(
              input.sdk,
              "lib/launcher/internal/resolveTtscserverBinary.js",
            ),
          )
          .resolveTtscserverBinary({ env: {} }),
        path.join(input.platform, relativeServer),
        path.join(producer, relativeServer),
      ),
      verifyBinary(
        "go",
        input
          .fromSdk(
            path.join(
              input.sdk,
              "lib/plugin/internal/source/resolveGoCompiler.js",
            ),
          )
          .resolveGoCompiler({}).binary,
        path.join(input.platform, relativeGo),
        path.join(producer, relativeGo),
      ),
      verifyGraph(input, "7.1", input.root),
    ];
  }

  export function verifyGraph(input: Workspace, line: "7.1", project: string) {
    const producer = `ttscgraph-${line}`;
    const file = `bin/${producer}${input.suffix}`;
    return verifyBinary(
      producer,
      input.installedGraph.resolveGraphBinary({}, project),
      path.join(input.graphPlatform, file),
      path.join(input.repository, "packages", `graph-${input.target}`, file),
    );
  }

  export function verifyNegativeControls(input: Workspace): void {
    const ttsc = `bin/ttsc${input.suffix}`;
    const wrong = input.fromSdk("ttsc/binary").resolveBinary({
      env: {
        TTSC_BINARY: path.join(input.platform, `bin/ttscserver${input.suffix}`),
      },
    });
    assert.throws(
      () =>
        verifyBinary(
          "ttsc",
          wrong,
          path.join(input.platform, ttsc),
          path.join(input.repository, "packages", `ttsc-${input.target}`, ttsc),
        ),
      /ttsc must resolve the candidate physical file/,
    );
    assert.throws(
      () =>
        packageRoot(
          input.requireInstalled,
          input.root,
          "@ttsc/missing-required-candidate",
        ),
      { code: "MODULE_NOT_FOUND" },
    );
  }

  function packageRoot(
    requireInstalled: NodeRequire,
    root: string,
    name: string,
  ): string {
    const manifest = fs.realpathSync.native(
      requireInstalled.resolve(`${name}/package.json`),
    );
    const modules = path.join(root, "node_modules");
    const relative = path.relative(modules, manifest);
    assert.ok(
      relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative),
      `${name} must come from the packed consumer: ${manifest}`,
    );
    assert.equal(
      manifest,
      fs.realpathSync.native(path.join(modules, name, "package.json")),
      `${name} must resolve the direct packed dependency`,
    );
    return path.dirname(manifest);
  }

  function verifyBinary(
    name: string,
    selected: string | null,
    candidate: string,
    producer: string,
  ) {
    assert.ok(
      typeof selected === "string",
      `${name} must select the installed candidate`,
    );
    const physical = fs.realpathSync.native(selected);
    assert.equal(
      physical,
      fs.realpathSync.native(candidate),
      `${name} must resolve the candidate physical file`,
    );
    const selectedIdentity = fs.statSync(selected, { bigint: true });
    const candidateIdentity = fs.statSync(candidate, { bigint: true });
    assert.equal(selectedIdentity.dev, candidateIdentity.dev);
    assert.equal(selectedIdentity.ino, candidateIdentity.ino);
    const hash = (file: string): string =>
      crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const sha256 = hash(selected);
    assert.equal(
      sha256,
      hash(producer),
      `${name} must consume the packed producer bytes`,
    );
    return { name, path: selected, physical, sha256 };
  }
}
