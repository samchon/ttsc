import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import { TtscBenchmarkPerformancePackage } from "./TtscBenchmarkPerformancePackage.ts";
import { TtscBenchmarkPerformanceProcess } from "./TtscBenchmarkPerformanceProcess.ts";
import { TtscBenchmarkPerformanceReleaseMemory } from "./TtscBenchmarkPerformanceReleaseMemory.ts";
import { TtscBenchmarkPerformanceReleaseTree } from "./TtscBenchmarkPerformanceReleaseTree.ts";
import type { ITtscBenchmarkPerformanceRelease } from "./structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Both installations of one comparison, in one temporary root.
 *
 * Each variant has its packages in `<root>/<variant>/node_modules` and its
 * projects below them, so that every project resolves the same packages. No
 * project names a plugin package in its manifest, because ttsc would then load
 * that plugin by itself. Temporary files and Go caches are separate as well.
 *
 * The automovie lane has a clone of that workspace in `<root>/<variant>`
 * instead, whose own packages are its dependencies.
 */
export class TtscBenchmarkPerformanceReleaseInstallation {
  /** Versions installed and measured by this process, published first. */
  public readonly variants: readonly ITtscBenchmarkPerformanceRelease.Variant[];

  /** Source file that an edit changes, relative to a project. */
  public static readonly EDITED: string =
    "src/internal/serializeCompilerError.ts";

  /** What an edit appends; `%` stands for the number of the edit. */
  private static readonly ADDITION: string =
    '\nexport const probe% = "probe-%-end";\n' +
    'export function drop%(): void { console.log("strip-me-%"); }\n';

  /** Projects that are a copy of ttsc's own sources. */
  private static readonly COPIES = ["plain", "strip", "lint"] as const;

  /** Commit of AutoMovie that is measured, the one automovie.yml watches. */
  private static readonly AUTOMOVIE: string =
    "db8bca053c840840fd15e6354cd0fc0e4eec9593";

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

  /** Creates a private root for one version or the paired comparison. */
  public constructor(variant?: ITtscBenchmarkPerformanceRelease.Variant) {
    this.variants = variant ? [variant] : ["release", "candidate"];
    this.root = fs.realpathSync.native(
      fs.mkdtempSync(
        path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "ttsc-release-"),
      ),
    );
  }

  /** Only the candidate needs a built checkout and local tarballs. */
  public install(): void {
    const repository: string = TtscBenchmarkConstant.REPOSITORY_ROOT;
    const published: string[] =
      TtscBenchmarkPerformanceReleaseInstallation.PACKAGES.map(
        (name) =>
          `${name === "ttsc" ? name : `@ttsc/${name}`}@${TtscBenchmarkPerformanceReleaseInstallation.release()}`,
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
    for (const variant of this.variants) {
      const directory: string = path.join(this.root, variant);
      fs.mkdirSync(directory);
      fs.writeFileSync(
        path.join(directory, "package.json"),
        JSON.stringify({ name: variant, private: true, version: "0.0.0" }),
      );
      const specs: string = [
        ...(variant === "release"
          ? published
          : this.pack(
              path.join(this.root, "packed"),
              TtscBenchmarkPerformanceReleaseInstallation.PACKAGES,
            )),
        installed("typescript"),
        installed("@types/node"),
        ...TtscBenchmarkPerformanceReleaseInstallation.DEPENDENCIES,
      ]
        .map((spec) => this.shell.quote(spec.replaceAll("\\", "/")))
        .join(" ");
      // No package here needs an install script. npm takes the one of
      // fsevents from the registry, which names a build that its tarball cannot
      // do, and then removes the package without a word.
      this.shell.shell(
        `npm install --ignore-scripts --no-audit --no-fund ${specs}`,
        directory,
      );
      this.requireStreams(variant);
      this.createState(variant);
      for (const kind of TtscBenchmarkPerformanceReleaseInstallation.COPIES)
        this.writeProject(variant, kind);
    }
  }

  /**
   * Packs the built checkout and clones AutoMovie once for each variant. The
   * clones differ only in their ttsc packages.
   */
  public installAutomovie(): void {
    const repository: string = TtscBenchmarkConstant.REPOSITORY_ROOT;
    const scripts: string = path.join(repository, ".github/workflows/scripts");
    const script = (name: string, ...arguments_: string[]): void =>
      void this.shell.shell(
        ["node", path.join(scripts, name), ...arguments_]
          .map((part) => this.shell.quote(part.replaceAll("\\", "/")))
          .join(" "),
        repository,
      );
    // consumer.cjs takes the tarballs from here.
    this.pack(
      path.join(repository, "experimental/tarballs"),
      ["ttsc", "unplugin", "lint", "evidence"],
      "ttsc-",
    );
    const release: string = this.shell
      .shell(
        `npm view ttsc@${TtscBenchmarkPerformanceReleaseInstallation.release()} version`,
        repository,
        { quiet: true },
      )
      .stdout.trim();
    for (const variant of this.variants) {
      const directory: string = path.join(this.root, variant);
      fs.mkdirSync(directory);
      for (const command of [
        "init --quiet",
        "config core.longpaths true",
        `fetch --quiet --depth 1 https://github.com/samchon/automovie ${TtscBenchmarkPerformanceReleaseInstallation.AUTOMOVIE}`,
        "checkout --quiet FETCH_HEAD",
      ])
        this.shell.shell(`git ${command}`, directory);
      if (variant === "candidate")
        script(
          "consumer.cjs",
          directory,
          "--package=@ttsc/lint",
          "--package=@ttsc/evidence",
        );
      script(
        "automovie-watch.cjs",
        "--pin",
        directory,
        ...(variant === "release" ? [release] : []),
      );
      // An older pnpm cannot start the one that the clone names on every system.
      // npx runs outside the clone, whose devEngines name another Node.
      const { packageManager } =
        TtscBenchmarkPerformancePackage.parseJsonRecord(
          fs.readFileSync(path.join(directory, "package.json"), "utf8"),
          "package.json of AutoMovie",
        );
      this.shell.shell(
        `npx --yes ${this.shell.quote(String(packageManager))} --dir ${variant} install --no-frozen-lockfile`,
        this.root,
      );
      this.requireStreams(variant);
      this.createState(variant);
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
    return path.join(
      this.root,
      variant,
      kind === "automovie" ? "packages/human" : kind,
    );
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

  /** Keep the harness settings but use the installed tools and private caches. */
  public environment(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    // On Windows an inherited spelling can shadow the key we set below.
    for (const key of Object.keys(env)) {
      const name: string = key.toUpperCase();
      if (
        (name.startsWith("TTSC_") && !name.startsWith("TTSC_BENCH_")) ||
        name.startsWith("TTSX_") ||
        name === "TTSC_BENCH_ADDITION" ||
        name === "GOCACHE" ||
        name === "GOCACHEPROG" ||
        name === "GOTMPDIR" ||
        // An enclosing ttsx can preload its own installation. An external
        // compilation cache also survives empty() on both sides (#3347).
        name === "NODE_OPTIONS" ||
        name === "NODE_PATH" ||
        name === "NODE_COMPILE_CACHE" ||
        name === "TEMP" ||
        name === "TMP" ||
        name === "TMPDIR"
      )
        delete env[key];
    }
    const state: string = this.state(variant);
    const temporary: string = path.join(state, "tmp");
    return Object.assign(env, {
      GOCACHE: path.join(state, "go"),
      GOTMPDIR: path.join(state, "gotmp"),
      TEMP: temporary,
      TMP: temporary,
      TMPDIR: temporary,
      // The host process cannot import this module.
      TTSC_BENCH_ADDITION: TtscBenchmarkPerformanceReleaseInstallation.ADDITION,
    });
  }

  /**
   * Build the plugin of each variant before measuring its project. The lint
   * preparation starts with empty plugin and Go caches and is traced (#3012).
   * The trace adds work, so these call bounds stay outside the scored samples.
   */
  public async prepare(
    kind: ITtscBenchmarkPerformanceRelease.Kind,
    log: (line: string) => void = (line) => process.stdout.write(line),
  ): Promise<void> {
    for (const variant of this.variants) {
      let trace: string | undefined;
      if (kind === "lint") {
        this.empty(variant, true);
        trace = fs.mkdtempSync(path.join(this.state(variant), "tmp/prepare-"));
      }
      const run = await this.run(
        variant,
        kind,
        [
          this.file(variant, "ttsc", "lib/launcher/ttsc.js"),
          "prepare",
          "-p",
          "tsconfig.json",
        ],
        false,
        trace,
      );
      if (trace) {
        if (!/^ttsc: prepared .+/m.test(run.stdout))
          throw new Error(`${variant} prepared no lint plugin`);
        const builds =
          TtscBenchmarkPerformanceReleaseInstallation.builds(trace);
        log(
          `${variant} cold lint preparation ${run.wall.toFixed(1)} ms, ` +
            `traced go build calls (ms) ${JSON.stringify(builds)}\n`,
        );
      }
    }
  }

  /** Read Go build call bounds in ms without logging paths. */
  private static builds(directory: string): number[] {
    const builds: number[] = [];
    for (const file of fs.readdirSync(directory)) {
      if (!file.endsWith(".jsonl")) continue;
      const pending = new Map<string, number>();
      const text = fs.readFileSync(path.join(directory, file), "utf8");
      for (const line of text.trimEnd().split("\n")) {
        // The writer starts an integrity failure on a fresh line, even
        // when the previous record already ended with a newline.
        const event = line === "" ? null : JSON.parse(line);
        if (event?.schema !== 1 || event.event === "integrity-failure")
          throw new Error("Invalid lint preparation trace");
        const kind = event.event;
        if (
          (kind !== "process-attempt" && kind !== "process-result") ||
          event.argv[1] !== "build" ||
          !/^go(?:\.exe)?$/i.test(path.basename(event.argv[0]))
        )
          continue;
        const id = event.invocation;
        if (kind === "process-attempt") {
          if (pending.has(id)) throw new Error("Duplicate lint build attempt");
          pending.set(id, Date.parse(event.startLowerBound));
        } else {
          const start = pending.get(id);
          if (start === undefined) throw new Error("Unmatched lint build");
          pending.delete(id);
          const ms = Date.parse(event.startUpperBound) - start;
          if (
            event.data.started !== true ||
            event.data.status !== 0 ||
            !Number.isFinite(ms) ||
            ms < 0
          )
            throw new Error("Invalid lint preparation build result");
          builds.push(ms);
        }
      }
      if (pending.size) throw new Error("Incomplete lint preparation trace");
    }
    if (!builds.length) throw new Error("No cold lint build observed");
    return builds;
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
      ...(
        [
          ...TtscBenchmarkPerformanceReleaseInstallation.COPIES,
          "automovie",
        ] as const
      ).map((kind) => this.project(variant, kind)),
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
    for (const kind of TtscBenchmarkPerformanceReleaseInstallation.COPIES)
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
   * @param trace Private directory for the lint setup only, absent by default.
   */
  public async run(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
    kind: ITtscBenchmarkPerformanceRelease.Kind,
    arguments_: readonly string[],
    observed: boolean = false,
    trace?: string,
  ): Promise<ITtscBenchmarkPerformanceRelease.IRun> {
    type Idle = Pick<ITtscBenchmarkPerformanceRelease.IRun, "native" | "peak">;
    const cwd: string = this.project(variant, kind);
    const env: NodeJS.ProcessEnv = this.environment(variant);
    if (trace) env.TTSC_E2E_TRACE = trace;
    const memory: TtscBenchmarkPerformanceReleaseMemory | undefined = observed
      ? await TtscBenchmarkPerformanceReleaseMemory.ready()
      : undefined;
    let stdout: string = "";
    let stderr: string = "";
    let wall: number;
    let peak: number | undefined;
    let rested: Idle | undefined;
    let completed = false;
    try {
      const started: number = performance.now();
      const child: ChildProcess = spawn(process.execPath, arguments_, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const failed = Promise.withResolvers<never>();
      const closed = Promise.withResolvers<number | string | null>();
      let drained = false;
      child.on("error", failed.reject);
      child.stdout?.on("error", failed.reject);
      child.stderr?.on("error", failed.reject);
      child.once("close", (code, signal) => {
        drained = true;
        closed.resolve(code ?? signal);
      });
      if (child.pid !== undefined) memory?.follow(child.pid);
      let rest: Promise<Idle | { error: unknown }> | undefined;
      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
        if (!memory || rest) return;
        const idle: string | undefined = /^IDLE (.*)\n/m.exec(stdout)?.[1];
        // The host stays alive after IDLE. Capture the peak or failure now.
        if (idle !== undefined)
          rest = memory.now(idle.split(" ").map(Number)).then(
            (native) => ({ native, peak: memory.peak }),
            (error: unknown) => ({ error }),
          );
      });
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      // A descendant can hold the pipes after the launcher exits. Expiry
      // rejects the measurement independently of kill or close (#3344).
      const limit = setTimeout(() => {
        failed.reject(
          new Error(`${variant} ${kind} ${arguments_.join(" ")} timed out`),
        );
      }, 1_200_000);
      try {
        const status = await Promise.race([closed.promise, failed.promise]);
        wall = performance.now() - started;
        if (status !== 0)
          throw new Error(
            `${variant} ${kind} ${arguments_.join(" ")} ended with ${status}\n` +
              `${stdout.slice(-3000)}\n${stderr.slice(-5000)}`,
          );
        const reading = rest && (await Promise.race([rest, failed.promise]));
        if (reading && "error" in reading) throw reading.error;
        rested = reading;
        completed = true;
      } finally {
        clearTimeout(limit);
        if (!drained) {
          TtscBenchmarkPerformanceReleaseInstallation.detach(child);
          if (
            child.pid !== undefined &&
            child.exitCode === null &&
            child.signalCode === null
          ) {
            try {
              TtscBenchmarkPerformanceReleaseTree.end(child);
            } catch {
              // Preserve the command failure if the system refuses the signal.
            }
          }
        }
      }
    } finally {
      try {
        peak = await memory?.stop();
      } catch (error) {
        // A sampler failure must not replace a more specific command error.
        if (completed) throw error;
      }
    }
    return {
      wall,
      peak,
      // A host's idle message ends its peak before the sampler stops.
      breakdown: rested ? undefined : memory?.breakdown,
      stdout,
      ...rested,
    };
  }

  /** Stop waiting for a failed launcher or its descendants to release pipes. */
  public static detach(child: ChildProcess): void {
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.channel?.unref();
    if (child.pid !== undefined) child.unref();
  }

  /**
   * Text that an edit appends to {@link EDITED}. The strip plugin removes the
   * call in it, so an output that still has the call was not transformed.
   */
  public static addition(index: number): string {
    return this.ADDITION.replaceAll("%", String(index));
  }

  /** Published version, or its tag, that the release variant installs. */
  private static release(): string {
    return process.env.TTSC_BENCH_RELEASE ?? "latest";
  }

  /**
   * Packs packages of the checkout together with the platform package of this
   * machine, and returns the tarballs.
   *
   * @param prefix What the file name of a scoped package starts with.
   */
  private pack(
    directory: string,
    names: readonly string[],
    prefix: string = "",
  ): string[] {
    fs.mkdirSync(directory, { recursive: true });
    return [...names, `ttsc-${process.platform}-${process.arch}`].map(
      (name) => {
        const file: string = path.join(
          directory,
          `${name.startsWith("ttsc") ? "" : prefix}${name}.tgz`,
        );
        this.shell.shell(
          `pnpm pack --out ${this.shell.quote(file)}`,
          path.join(TtscBenchmarkConstant.REPOSITORY_ROOT, "packages", name),
        );
        return file;
      },
    );
  }

  /**
   * Loads the event streams that `ttsc --watch` uses on macOS from where the
   * installed ttsc loads them. Without them ttsc falls back to one `fs.watch`
   * for each file, and a lane would measure that instead.
   */
  private requireStreams(
    variant: ITtscBenchmarkPerformanceRelease.Variant,
  ): void {
    if (process.platform === "darwin")
      createRequire(
        fs.realpathSync(this.file(variant, "ttsc", "package.json")),
      )("fsevents");
  }

  private state(variant: ITtscBenchmarkPerformanceRelease.Variant): string {
    return path.join(this.root, `state-${variant}`);
  }

  private createState(variant: ITtscBenchmarkPerformanceRelease.Variant): void {
    for (const name of ["tmp", "go", "gotmp"])
      fs.mkdirSync(path.join(this.state(variant), name), { recursive: true });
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
    if (!TtscBenchmarkObject.isRecord(compilerOptions))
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
