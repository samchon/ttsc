import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkPerformancePackage } from "./TtscBenchmarkPerformancePackage.ts";
import { TtscBenchmarkPerformanceProcess } from "./TtscBenchmarkPerformanceProcess.ts";
import { TtscBenchmarkPerformanceReleaseMemory } from "./TtscBenchmarkPerformanceReleaseMemory.ts";
import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Both installations of one comparison, in one temporary root.
 *
 * Each variant has its packages in `<root>/<variant>/node_modules` and its
 * projects below them, so that every project resolves the same packages. No
 * project names a plugin package in its manifest, because ttsc would then load
 * that plugin by itself. Temporary files and Go caches are separate as well.
 */
export class TtscBenchmarkPerformanceReleaseInstallation {
  /** Both variants, the published one first. */
  public static readonly VARIANTS: readonly ITtscBenchmarkPerformanceRelease.Variant[] =
    ["release", "candidate"];

  /** Source file that an edit changes, relative to a project. */
  public static readonly EDITED: string =
    "src/internal/serializeCompilerError.ts";

  /** What an edit appends; `%` stands for the number of the edit. */
  private static readonly ADDITION: string =
    '\nexport const probe% = "probe-%-end";\n' +
    'export function drop%(): void { console.log("strip-me-%"); }\n';

  /** Packages of ttsc that both variants install. */
  private static readonly PACKAGES: readonly string[] = [
    "ttsc",
    "lint",
    "strip",
    "unplugin",
    "metro",
  ];

  /** What the measured project, a copy of ttsc's own sources, imports. */
  private static readonly DEPENDENCIES: readonly string[] = [
    "acorn@8.16.0",
    "cjs-module-lexer@2.2.1",
    "tinyglobby@0.2.12",
    "yaml@2",
  ];

  /**
   * Entries of ttsc's cache that belong to a built plugin and not to a project.
   * They stay when a project starts with an empty cache.
   */
  private static readonly PLUGIN_ENTRIES: ReadonlySet<string> = new Set([
    ".workspace-root",
    "go-build",
    "package-artifacts",
    "plugins",
  ]);

  /** Absolute physical path of the temporary root. */
  public readonly root: string;

  private readonly shell: TtscBenchmarkPerformanceProcess =
    new TtscBenchmarkPerformanceProcess({ tsconfigFiles: "", verbose: true });

  /** Creates the empty temporary root. */
  public constructor() {
    this.root = fs.realpathSync.native(
      fs.mkdtempSync(
        path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "ttsc-release-"),
      ),
    );
  }

  /** Packs the built checkout and installs both variants with their projects. */
  public install(): void {
    const repository: string = TtscBenchmarkConstant.REPOSITORY_ROOT;
    const packed: string = path.join(this.root, "packed");
    fs.mkdirSync(packed);
    const tarballs: string[] = [
      ...TtscBenchmarkPerformanceReleaseInstallation.PACKAGES,
      `ttsc-${process.platform}-${process.arch}`,
    ].map((name) => {
      const file: string = path.join(packed, `${name}.tgz`);
      this.shell.shell(
        `pnpm pack --out ${this.shell.quote(file)}`,
        path.join(repository, "packages", name),
      );
      return file;
    });
    const published: string[] =
      TtscBenchmarkPerformanceReleaseInstallation.PACKAGES.map(
        (name) =>
          `${name === "ttsc" ? name : `@ttsc/${name}`}@${process.env.TTSC_BENCH_RELEASE ?? "latest"}`,
      );
    const installed = (name: string): string =>
      `${name}@${TtscBenchmarkPerformancePackage.readRequiredVersion(
        path.join(
          repository,
          "packages/ttsc/node_modules",
          name,
          "package.json",
        ),
      )}`;
    for (const variant of TtscBenchmarkPerformanceReleaseInstallation.VARIANTS) {
      const directory: string = path.join(this.root, variant);
      fs.mkdirSync(directory);
      fs.writeFileSync(
        path.join(directory, "package.json"),
        JSON.stringify({ name: variant, private: true, version: "0.0.0" }),
      );
      const specs: string = [
        ...(variant === "release" ? published : tarballs),
        installed("typescript"),
        installed("@types/node"),
        ...TtscBenchmarkPerformanceReleaseInstallation.DEPENDENCIES,
      ]
        .map((spec) => this.shell.quote(spec.replaceAll("\\", "/")))
        .join(" ");
      this.shell.shell(`npm install --no-audit --no-fund ${specs}`, directory);
      for (const name of ["tmp", "go", "gotmp"])
        fs.mkdirSync(path.join(this.state(variant), name), { recursive: true });
      for (const kind of ["plain", "strip", "lint"] as const)
        this.writeProject(variant, kind);
    }
  }

  /** Deletes the temporary root. */
  public dispose(): void {
    fs.rmSync(this.root, { force: true, maxRetries: 10, recursive: true });
  }

  /** Absolute directory of a project. */
  public project(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ): string {
    return path.join(this.root, variant, kind);
  }

  /** Absolute path of a file in an installed ttsc package. */
  public file(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    name: string,
    inner: string,
  ): string {
    return path.join(this.root, variant, "node_modules", name, inner);
  }

  /** Version of ttsc that a variant installed. */
  public version(variant: ITtscBenchmarkPerformanceRelease.Variant): string {
    return TtscBenchmarkPerformancePackage.readRequiredVersion(
      this.file(variant, "ttsc", "package.json"),
    );
  }

  /** Complete environment of every process of a variant. */
  public environment(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
  ): NodeJS.ProcessEnv {
    const temporary: string = path.join(this.state(variant), "tmp");
    return {
      ...process.env,
      GOCACHE: path.join(this.state(variant), "go"),
      GOTMPDIR: path.join(this.state(variant), "gotmp"),
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
      // The host process cannot import this module.
      TTSC_BENCH_ADDITION: TtscBenchmarkPerformanceReleaseInstallation.ADDITION,
    };
  }

  /** Builds the plugin of a project, so that no later measure contains it. */
  public async prepare(
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ): Promise<void> {
    for (const variant of TtscBenchmarkPerformanceReleaseInstallation.VARIANTS)
      await this.run(variant, kind, [
        this.file(variant, "ttsc", "lib/launcher/ttsc.js"),
        "prepare",
        "-p",
        "tsconfig.json",
      ]);
  }

  /**
   * Forgets what earlier commands stored for the projects of a variant.
   *
   * @param plugins Whether the built plugins and their Go objects go as well.
   */
  public empty(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    plugins: boolean = false,
  ): void {
    const clear = (directory: string, keep?: ReadonlySet<string>): void => {
      if (!fs.existsSync(directory)) return;
      for (const name of fs.readdirSync(directory))
        if (keep?.has(name) !== true)
          fs.rmSync(path.join(directory, name), {
            force: true,
            maxRetries: 10,
            recursive: true,
          });
    };
    clear(path.join(this.state(variant), "tmp"));
    if (plugins) {
      clear(path.join(this.state(variant), "go"));
      clear(path.join(this.state(variant), "gotmp"));
    }
    for (const directory of [
      path.join(this.root, variant),
      ...(["plain", "strip", "lint"] as const).map((kind) =>
        this.project(variant, kind),
      ),
    ]) {
      const cache: string = path.join(directory, "node_modules/.cache");
      clear(cache, new Set(["ttsc"]));
      clear(
        path.join(cache, "ttsc"),
        plugins
          ? undefined
          : TtscBenchmarkPerformanceReleaseInstallation.PLUGIN_ENTRIES,
      );
    }
    for (const kind of ["plain", "strip", "lint"] as const)
      clear(path.join(this.project(variant, kind), "lib"));
  }

  /** Puts the original sources back into a project that a command rewrote. */
  public restore(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ): void {
    const source: string = path.join(this.project(variant, kind), "src");
    fs.rmSync(source, { force: true, maxRetries: 10, recursive: true });
    this.copySources(source);
  }

  /**
   * Runs one Node process of a variant to its end.
   *
   * @param observed Whether its memory is followed. A time that is reported
   *   comes from a run without it.
   */
  public async run(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
    arguments_: readonly string[],
    observed: boolean = false,
  ): Promise<ITtscBenchmarkPerformanceRelease.IRun> {
    const memory: TtscBenchmarkPerformanceReleaseMemory | undefined = observed
      ? await TtscBenchmarkPerformanceReleaseMemory.ready()
      : undefined;
    const started: number = performance.now();
    const child: ChildProcess = spawn(process.execPath, arguments_, {
      cwd: this.project(variant, kind),
      env: this.environment(variant),
      stdio: ["ignore", "pipe", "pipe"],
    });
    memory?.follow(child.pid!);
    let stdout: string = "";
    let stderr: string = "";
    let rest:
      | Promise<Pick<ITtscBenchmarkPerformanceRelease.IRun, "native" | "peak">>
      | undefined;
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      const idle: string | undefined = /^IDLE (.*)\n/m.exec(stdout)?.[1];
      // What the process measures after that belongs to no peak.
      if (memory !== undefined && idle !== undefined)
        rest ??= memory
          .now(idle.split(" ").map(Number))
          .then((native) => ({ native, peak: memory.peak }));
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const limit: NodeJS.Timeout = setTimeout(
      () => child.kill("SIGKILL"),
      1_200_000,
    );
    const status: number | string | null = await new Promise(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve(code ?? signal));
      },
    );
    const wall: number = performance.now() - started;
    clearTimeout(limit);
    const rested = await rest;
    const peak: number | undefined = await memory?.stop();
    if (status !== 0)
      throw new Error(
        `${variant} ${kind} ${arguments_.join(" ")} ended with ${status}\n` +
          `${stdout.slice(-3000)}\n${stderr.slice(-5000)}`,
      );
    return {
      wall,
      peak,
      stdout,
      ...rested,
    };
  }

  /**
   * Text that an edit appends to {@link EDITED}. The strip plugin removes the
   * call in it, so an output that still has the call was not transformed.
   */
  public static addition(index: number): string {
    return this.ADDITION.replaceAll("%", String(index));
  }

  private state(variant: ITtscBenchmarkPerformanceRelease.Variant): string {
    return path.join(this.root, `state-${variant}`);
  }

  private copySources(target: string): void {
    fs.cpSync(
      path.join(TtscBenchmarkConstant.REPOSITORY_ROOT, "packages/ttsc/src"),
      target,
      { recursive: true },
    );
    fs.writeFileSync(
      path.join(target, "entry.ts"),
      'process.stdout.write("RESULT {}\\n");\n',
    );
  }

  private writeProject(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
  ): void {
    const directory: string = this.project(variant, kind);
    const write = (name: string, value: unknown): void =>
      fs.writeFileSync(path.join(directory, name), JSON.stringify(value));
    fs.mkdirSync(directory);
    this.copySources(path.join(directory, "src"));
    write("package.json", { name: kind, private: true, version: "0.0.0" });
    const { compilerOptions } = TtscBenchmarkPerformancePackage.parseJsonRecord(
      fs.readFileSync(
        path.join(
          TtscBenchmarkConstant.REPOSITORY_ROOT,
          "config/tsconfig.json",
        ),
        "utf8",
      ),
      "config/tsconfig.json",
    );
    if (!TtscBenchmarkPerformancePackage.isRecord(compilerOptions))
      throw new Error("config/tsconfig.json has no compilerOptions");
    write("tsconfig.json", {
      compilerOptions: {
        ...compilerOptions,
        outDir: "lib",
        rootDir: "src",
        types: ["node"],
        ...(kind === "plain"
          ? {}
          : {
              plugins: [
                {
                  configFile: `${kind}.config.json`,
                  transform: `@ttsc/${kind}`,
                },
              ],
            }),
      },
      include: ["src"],
    });
    if (kind === "strip")
      write("strip.config.json", { calls: ["console.log"] });
    if (kind === "lint")
      write("lint.config.json", {
        // Another width than the sources have gives the formatter work.
        format: { printWidth: 100, severity: "off" },
        rules: this.rules(),
      });
  }

  /** The rules of the evidence template, reported without failing the command. */
  private rules(): Record<string, string> {
    const text: string = fs.readFileSync(
      path.join(
        TtscBenchmarkConstant.REPOSITORY_ROOT,
        "benchmarks/evidence/template/base/config/lint.config.ts",
      ),
      "utf8",
    );
    const rules: Record<string, string> = {};
    for (const [, name] of text.matchAll(
      /^ {4}"?([\w/@-]+)"?: (?:"error"|\["error")/gm,
    ))
      rules[name!] = "warning";
    if (Object.keys(rules).length < 100)
      throw new Error("the evidence template names too few lint rules");
    return rules;
  }
}
