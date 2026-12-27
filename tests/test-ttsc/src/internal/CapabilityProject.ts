import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { loadProjectPlugins } from "../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { resolveCapabilityPluginResolution } from "../../../../packages/ttsc/src/plugin/resolveCapabilityPlugins";
import { TestProject } from "../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "./AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "./AuthoredGoTool";

/** A private check plugin with a real capability record and binary cache. */
export class CapabilityProject {
  public readonly root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capability-source-"),
  );
  private readonly go = new AuthoredGoTool(path.join(this.root, "sdk"));
  private readonly env: NodeJS.ProcessEnv;

  public constructor(files: Record<string, string> = {}) {
    TestProject.writeFiles(this.root, {
      "one.cjs": "// one\n",
      "package.json": '{"name":"app"}',
      "plugin/go.mod": "module example.com/plugin\n",
      "plugin/main.go": "package main\n",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { plugins: [{ transform: "./one.cjs" }] },
        files: [],
      }),
      ...files,
    });
    fs.mkdirSync(path.join(this.root, "node_modules"));
    this.link(
      fs.realpathSync.native(
        path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
      ),
      "node_modules/typescript",
    );
    const evaluator = new AuthoredDescriptorEvaluator(() => ({
      capabilities: { graph: true },
      hostInputHashes: {},
      name: "one",
      source: path.join(this.root, "plugin"),
      stage: "check",
    }));
    this.go.authorOverlay();
    this.env = SidecarEnvironment.merge(process.env, {
      CGO_ENABLED: "0",
      GOENV: "off",
      GOFLAGS: undefined,
      GOROOT: undefined,
      GOTOOLCHAIN: "local",
      NODE_OPTIONS: undefined,
      TTSC_CACHE_DIR: path.join(this.root, "cache"),
      TTSC_GO_BINARY: this.go.binary,
      TTSC_GO_CACHE_DIR: path.join(this.root, "go-cache"),
      TTSC_NODE_BINARY: this.go.authorNode(),
      TTSC_TSGO_BINARY: undefined,
      TTSC_TSGO_SOURCE: undefined,
    });
    this.go.reply = (query) => {
      if (query.binary !== this.go.binary) return evaluator.answer(query);
      if (query.args[0] !== "build") return undefined;
      fs.writeFileSync(
        path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
        "authored binary",
      );
      return {};
    };
    AuthoredGoTool.settle();
  }

  public link(target: string, name: string): void {
    fs.symlinkSync(
      path.resolve(this.root, target),
      path.resolve(this.root, name),
      process.platform === "win32" ? "junction" : "dir",
    );
  }

  public resolve() {
    let loads = 0;
    const result = this.go.run(() =>
      resolveCapabilityPluginResolution(
        { capability: "graph", cwd: this.root, tsconfig: "tsconfig.json" },
        {
          binary: () => {
            ++loads;
            return "helper";
          },
          env: this.env,
        },
      ),
    );
    return {
      binary: result.plugins[0]?.binary,
      current: () => this.go.run(() => result.isCurrent()),
      loads,
      status: result.status,
    };
  }

  public load(
    onWatchInputs: (inputs: readonly string[]) => void,
    watchReplacementLinks = false,
  ): ReturnType<typeof loadProjectPlugins> {
    return this.go.run(() =>
      loadProjectPlugins({
        binary: "helper",
        cwd: this.root,
        env: this.env,
        onWatchInputs,
        tsconfig: "tsconfig.json",
        watchReplacementLinks,
      }),
    );
  }
}
