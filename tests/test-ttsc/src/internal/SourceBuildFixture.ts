import fs from "node:fs";
import path from "node:path";

import { buildSourcePlugin } from "../../../../packages/ttsc/src/plugin/internal/source/buildSourcePlugin";
import { TestProject } from "../../../utils/src/TestProject";
import { AuthoredGoTool } from "./AuthoredGoTool";

/** One private plugin, with the build command answered by a marker file. */
export class SourceBuildFixture {
  public readonly root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-source-build-"),
  );
  public readonly source = path.join(this.root, "source");
  public readonly cacheDir = path.join(this.root, "cache");
  public readonly go = new AuthoredGoTool(path.join(this.root, "sdk"));
  public readonly env = {
    GOENV: "off",
    GOTOOLCHAIN: "local",
    TTSC_GO_BINARY: this.go.binary,
  };
  public builds = 0;

  public constructor() {
    TestProject.writeFiles(this.root, {
      "source/go.mod": "module example.com/source\n",
      "source/main.go": "package main\n",
    });
    this.go.reply = ({ args, cwd }) => {
      if (args[0] !== "build") return undefined;
      ++this.builds;
      fs.writeFileSync(path.join(cwd, args[args.indexOf("-o") + 1]!), "built");
      return {};
    };
    AuthoredGoTool.settle();
  }

  public build(
    options: Partial<Parameters<typeof buildSourcePlugin>[0]> = {},
  ): string {
    return this.go.run(() =>
      buildSourcePlugin({
        baseDir: this.root,
        cacheDir: this.cacheDir,
        env: this.env,
        overlayDirs: [],
        pluginName: "source",
        quiet: true,
        source: this.source,
        tsgoVersion: "unit",
        ttscVersion: "unit",
        ...options,
      }),
    );
  }
}
