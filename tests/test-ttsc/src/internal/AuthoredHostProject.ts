import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { loadProjectPlugins } from "../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "./AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "./AuthoredGoTool";
import type { answerCommands } from "./answerCommands";

/**
 * One project whose plugins are of every kind a native host can hold.
 *
 * `check` is a check with a linked form and the contributor `rules`. `linked` is
 * a transform library, `host` an executable that preserves the check's sources,
 * `legacy` the same executable without that promise, and the source of `absent`
 * does not exist. Go and the descriptor runtime are answered here, and each
 * binary says what Go built it from.
 */
export class AuthoredHostProject {
  /** The text of the project's one source file. */
  public readonly authored = "export const answer = 42;\n";

  public readonly root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["src/index.ts"]}',
      "src/index.ts": this.authored,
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

  public readonly go = new AuthoredGoTool(this.file("sdk"));

  /** What the project's commands add to the environment of the process. */
  public readonly environment: NodeJS.ProcessEnv;

  /** What Go has built since the last load began. */
  public builds: AuthoredHostProject.IBuild[] = [];

  /** The answer to every build, in place of a binary. */
  public failing: answerCommands.IReply | undefined;

  /** Look at a workspace while Go builds in it. */
  public inspect: (
    build: AuthoredHostProject.IBuild,
    workspace: string,
  ) => void = () => {};

  public constructor() {
    fs.mkdirSync(this.file("node_modules"));
    fs.symlinkSync(
      fs.realpathSync.native(
        path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
      ),
      this.file("node_modules/typescript"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const capabilities = { preservesCheckSources: true };
    const descriptors: Record<string, object> = {
      check: {
        stage: "check",
        source: this.file("check/cmd"),
        linkedCheckSource: this.file("check/_linked"),
        contributors: [{ name: "evidence", source: this.file("rules") }],
      },
      linked: {
        stage: "transform",
        source: this.file("linked/plugin"),
        capabilities,
      },
      host: { stage: "transform", source: this.file("host"), capabilities },
      legacy: { stage: "transform", source: this.file("host") },
      absent: { stage: "transform", source: this.file("absent") },
    };
    const evaluator = new AuthoredDescriptorEvaluator((request) => {
      const name = path.basename(request, ".cjs");
      return { name, hostInputHashes: {}, ...descriptors[name] };
    });
    this.go.authorOverlay();
    this.environment = {
      CGO_ENABLED: "0",
      GOENV: "off",
      GOFLAGS: undefined,
      GOTOOLCHAIN: "local",
      TTSC_CACHE_DIR: undefined,
      TTSC_GO_BINARY: this.go.binary,
      TTSC_NODE_BINARY: this.go.authorNode(),
      TTSC_TSGO_BINARY: undefined,
      TTSC_TSGO_SOURCE: undefined,
    };
    AuthoredGoTool.settle();
    this.go.reply = (query) =>
      query.binary === this.go.binary
        ? this.compile(query)
        : evaluator.answer(query);
  }

  /** The path of a file of the project, which `name` tells with slashes. */
  public file(name: string): string {
    return path.join(this.root, ...name.split("/"));
  }

  /** The configured entries of these plugins. */
  public entries(names: readonly string[]): { transform: string }[] {
    return names.map((name) => ({ transform: `./plugins/${name}.cjs` }));
  }

  /** Load these plugins as a command does. */
  public load(
    names: readonly string[],
    skipStandaloneCheck: Parameters<
      typeof loadProjectPlugins
    >[0]["skipStandaloneCheck"] = true,
    checksOnly = false,
  ) {
    this.builds = [];
    const loaded = this.go.run(() =>
      loadProjectPlugins({
        binary: "",
        cacheDir: this.file("cache"),
        checksOnly,
        cwd: this.root,
        entries: this.entries(names),
        env: SidecarEnvironment.merge(process.env, this.environment),
        skipStandaloneCheck,
        tsconfig: this.file("tsconfig.json"),
      }),
    );
    return {
      builds: this.builds,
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
  }

  /** Read the workspace the product composed, and write it as the binary. */
  private compile(
    query: answerCommands.ICommand,
  ): answerCommands.IReply | undefined {
    if (query.args[0] !== "build") return undefined;
    if (this.failing !== undefined) return this.failing;
    const entry = query.args.at(-1)!;
    const imports = path.join(query.cwd, entry, "ttsc_contributions.go");
    const build: AuthoredHostProject.IBuild = {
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
    this.inspect(build, query.cwd);
    this.builds.push(build);
    fs.writeFileSync(
      path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
      JSON.stringify(build),
    );
    return {};
  }
}

export namespace AuthoredHostProject {
  /** One build Go was asked for. */
  export interface IBuild {
    /** The package that is built, relative to its module. */
    entry: string;

    /** The linked packages, in the order of the imports that initialize them. */
    packages: string[];
  }
}
