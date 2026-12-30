import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { runTtsx } from "../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { TestProject } from "../../../utils/src/TestProject";
import { AuthoredCompiler } from "./AuthoredCompiler";
import type { AuthoredLauncherSystem } from "./AuthoredLauncherSystem";
import type { answerCommands } from "./answerCommands";

/**
 * A project that the production ttsx launcher runs in process, with an authored
 * compiler and an authored operating system. Its entry is `src/main.ts`, and
 * its cache is `.cache`.
 */
export class AuthoredLauncherProject {
  public readonly root: string = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-launcher-"),
  );
  public readonly compiler: AuthoredCompiler = new AuthoredCompiler(this.root);

  /** What selects this project and its compiler. */
  public readonly options: readonly string[] = [
    "--cwd",
    this.root,
    "--binary",
    this.compiler.binary,
  ];

  /** Every compiler command of the last run. */
  public commands: answerCommands.ICommand[] = [];

  private edition: number = 0;

  public constructor() {
    this.write("package.json", { name: "app" });
    this.write("tsconfig.json", { include: ["src"] });
    this.write("src/main.ts", "export const main = 0;\n");
  }

  public at(name: string): string {
    return path.join(this.root, ...name.split("/"));
  }

  public write(name: string, value: unknown): void {
    fs.mkdirSync(path.dirname(this.at(name)), { recursive: true });
    fs.writeFileSync(
      this.at(name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  }

  /** Edit the entry, so the next run has to compile. */
  public edit(): string {
    const text = `export const main = ${++this.edition};`;
    this.write("src/main.ts", `${text}\n`);
    return text;
  }

  /** Run ttsx, and count the compiles. A run directory goes with its program. */
  public async run(
    system: AuthoredLauncherSystem,
    argv: readonly string[] = [
      ...this.options,
      "--cache-dir",
      ".cache",
      "src/main.ts",
    ],
  ): Promise<{ code: number; compiles: number }> {
    this.compiler.settle();
    this.compiler.taken();
    const code = await this.compiler.run(() => runTtsx([...argv], system));
    for (const { options } of system.programs)
      if (options.env!.TTSX_RUNTIME_RUN_DIR !== undefined)
        assert.equal(
          fs.existsSync(options.env!.TTSX_RUNTIME_RUN_DIR),
          false,
          "the run directory goes with its program",
        );
    this.commands = this.compiler.taken();
    return {
      code,
      compiles: this.commands.filter(({ args }) =>
        args.includes("--listEmittedFiles"),
      ).length,
    };
  }

  /** The entry's code as the hooks of a started program find it. */
  public static loaded(request: AuthoredLauncherSystem.IRequest): string {
    const manifest = JSON.parse(
      fs.readFileSync(request.options.env!.TTSX_RUNTIME_MANIFEST!, "utf8"),
    ) as { emitDir: string; entryFile: string; outputs: string[] };
    return (
      RuntimeEmitBundle.open(manifest.emitDir)?.read(manifest.entryFile) ??
      fs.readFileSync(manifest.entryFile, "utf8")
    );
  }
}
