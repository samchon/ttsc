import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../utils/src/TestProject";
import { answerCommands } from "./answerCommands";

/**
 * A compiler that runs in this process and answers ttsc as `tsc` does.
 *
 * It installs a package with the names of the native compiler's, so ttsc
 * resolves, identifies and trusts it by its ordinary rules. A command to it
 * reads the project from disk, checks two kinds of error, writes one output per
 * source and prints what `tsc` prints for the same arguments. Every output
 * names everything its compile read: options, module format, and the content of
 * each import. So any stale output differs from a fresh one.
 *
 * This is the one place of the unit suite that states the compiler's report:
 * diagnostics, `TSFILE:` rows, the file list, the resolution trace, the shown
 * configuration, the build information and the exit status.
 */
export class AuthoredCompiler {
  /** The executable ttsc resolves from {@link root}. */
  public readonly binary: string;

  /** Every command handed to the compiler, in order. */
  public readonly commands: answerCommands.ICommand[] = [];

  /** Replaces the answer of the next compile, once. */
  public interfere:
    | ((
        reply: answerCommands.IReply,
        command: answerCommands.ICommand,
      ) => answerCommands.IReply)
    | undefined;

  private readonly clock = TestProject.tmpdir("ttsx-authored-clock-");

  public constructor(root: string) {
    const platform = `typescript-${process.platform}-${process.arch}`;
    const native = path.join(root, "node_modules", "@typescript", platform);
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    write(
      path.join(root, "node_modules", "typescript", "package.json"),
      JSON.stringify({ name: "typescript", version: AuthoredCompiler.VERSION }),
    );
    write(
      path.join(native, "package.json"),
      JSON.stringify({
        name: `@typescript/${platform}`,
        version: AuthoredCompiler.VERSION,
      }),
    );
    write(path.join(native, "lib", "lib.d.ts"), "interface Array<T> {}\n");
    this.binary = path.join(
      native,
      "lib",
      process.platform === "win32" ? "tsc.exe" : "tsc",
    );
    write(this.binary, "an authored compiler, never started\n");
    fs.chmodSync(this.binary, 0o755);
  }

  /** Run a synchronous task whose compiler commands are answered here. */
  public run<T>(task: () => T): T {
    return answerCommands((command) => {
      if (command.binary !== this.binary)
        throw new Error(`An unexpected command: ${command.binary}`);
      this.commands.push(command);
      const compiles =
        AuthoredCompiler.parse(command.args).has("--listEmittedFiles") &&
        !command.args.includes("--listFilesOnly");
      const interfere = compiles ? this.interfere : undefined;
      if (interfere !== undefined) this.interfere = undefined;
      const reply = this.answer(command);
      return interfere === undefined ? reply : interfere(reply, command);
    }, task);
  }

  /**
   * Let the file clock leave the tick of every earlier write. ttsc trusts no
   * content written in the tick it is read in.
   */
  public settle(): void {
    const tick = path.join(this.clock, "tick");
    fs.writeFileSync(tick, "");
    if (!PluginContentIdentities.settle(tick, this.clock))
      throw new Error("The file clock does not advance.");
  }

  /** Commands since the last call, forgetting them. */
  public taken(): answerCommands.ICommand[] {
    return this.commands.splice(0);
  }

  private answer(command: answerCommands.ICommand): answerCommands.IReply {
    if (command.args[0] === "--version")
      return { stdout: `Version ${AuthoredCompiler.VERSION}\n` };
    const flags = AuthoredCompiler.parse(command.args);
    const at = (file: string): string => path.resolve(command.cwd, file);
    const config = at(flags.get("-p")!);
    const project = AuthoredCompiler.configuration(config);
    const options: Record<string, unknown> = { ...project.compilerOptions };
    for (const [name, value] of flags)
      if (name.startsWith("--"))
        if (value === "null") delete options[name.slice(2)];
        else
          options[name.slice(2)] =
            value === "true" ? true : value === "false" ? false : value;
    const roots = AuthoredCompiler.roots(config, project);
    if (options.showConfig === true)
      return {
        stdout: `${JSON.stringify({
          compilerOptions: options,
          files: roots.map(
            (file) =>
              "./" +
              path.relative(path.dirname(config), file).replace(/\\/g, "/"),
          ),
        })}\n`,
      };
    if (roots.length === 0)
      return {
        status: 1,
        stdout: `error TS18003: No inputs were found in config file '${config}'.\n`,
      };

    const trace: string[] = [];
    const diagnostics: string[] = [];
    const sources = new Map<string, string>();
    const outputs = new Map<string, string>();
    const library = path.join(path.dirname(this.binary), "lib.d.ts");
    const pending = [...roots];
    for (let file = pending.shift(); file; file = pending.shift()) {
      if (sources.has(file)) continue;
      const text = fs.readFileSync(file, "utf8");
      sources.set(file, text);
      const report = (offset: number, message: string): void => {
        const before = text.slice(0, offset).split("\n");
        diagnostics.push(
          `${path.relative(command.cwd, file!).replace(/\\/g, "/")}(${before.length},${before.at(-1)!.length + 1}): error ${message}`,
        );
      };
      const read: string[] = [];
      for (const match of text.matchAll(
        /import \{ (\w+) \} from "([^"]+)";/g,
      )) {
        const [, name, specifier] = match as unknown as [
          string,
          string,
          string,
        ];
        const target = AuthoredCompiler.resolve(file, specifier, trace);
        if (target === undefined) {
          report(
            match.index + match[0].indexOf('"'),
            `TS2307: Cannot find module '${specifier}' or its corresponding type declarations.`,
          );
          continue;
        }
        pending.push(target);
        const imported = fs.readFileSync(target, "utf8");
        read.push(`${specifier} ${AuthoredCompiler.digest(imported)}`);
        if (!new RegExp(`\\bconst ${name}\\b`).test(imported))
          report(
            match.index + match[0].indexOf(name),
            `TS2305: Module '"${specifier}"' has no exported member '${name}'.`,
          );
      }
      const mismatch = /const (\w+): number = "/.exec(text);
      if (mismatch !== null)
        report(
          mismatch.index + "const ".length,
          "TS2322: Type 'string' is not assignable to type 'number'.",
        );
      if (file.endsWith(".d.ts") || typeof options.outDir !== "string")
        continue;
      const output = path.join(
        at(options.outDir),
        path
          .relative(at(String(options.rootDir)), file)
          .replace(/\.tsx?$/, ".js"),
      );
      const map = options.sourceMap === true;
      outputs.set(
        output,
        [
          `// ${String(options.target)} ${AuthoredCompiler.format(file)} ${String(options.strict)}`,
          ...read.map((entry) => `// ${entry}`),
          text.replace(/: (?:number|string)\b/g, "") +
            (map ? `//# sourceMappingURL=${path.basename(output)}.map` : ""),
        ].join("\n"),
      );
      if (map)
        outputs.set(
          `${output}.map`,
          JSON.stringify({
            version: 3,
            file: path.basename(output),
            sources: [path.relative(path.dirname(output), file)],
            names: [],
            mappings: "AAAA",
          }),
        );
    }

    const lines: string[] = [];
    if (options.traceResolution === true) lines.push(...trace);
    if (options.listFilesOnly === true)
      return {
        stdout: [...lines, library, ...sources.keys(), ""].join("\n"),
      };
    const failed = diagnostics.length !== 0;
    const emits =
      options.noEmit !== true && !(failed && options.noEmitOnError === true);
    lines.push(...diagnostics);
    const written = this.emit(options, emits, sources, outputs, at);
    if (options.listEmittedFiles === true)
      lines.push(...written.map((file) => `TSFILE: ${file}`));
    if (options.listFiles === true) lines.push(library, ...sources.keys());
    return {
      status: failed ? (emits ? 2 : 1) : 0,
      stdout: lines.length === 0 ? "" : lines.join("\n") + "\n",
    };
  }

  /**
   * Write the outputs, and with `incremental` only those whose source moved
   * since the build information that lies at `tsBuildInfoFile`.
   */
  private emit(
    options: Record<string, unknown>,
    emits: boolean,
    sources: ReadonlyMap<string, string>,
    outputs: ReadonlyMap<string, string>,
    at: (file: string) => string,
  ): string[] {
    const written: string[] = [];
    const place = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      written.push(file);
    };
    if (options.incremental !== true) {
      if (emits) for (const [file, text] of outputs) place(file, text);
      return written;
    }
    const buildInfo = at(String(options.tsBuildInfoFile));
    const directory = path.dirname(buildInfo);
    const relative = (file: string): string => {
      const name = path.relative(directory, file).replace(/\\/g, "/");
      return name.startsWith(".") || path.isAbsolute(name) ? name : `./${name}`;
    };
    const outputOf = (source: string): string =>
      path.join(
        at(String(options.outDir)),
        path
          .relative(at(String(options.rootDir)), source)
          .replace(/\.tsx?$/, ".js"),
      );
    const names = [...sources.keys()];
    const versions = names.map((source) =>
      AuthoredCompiler.digest(
        (outputs.get(outputOf(source)) ?? "") + sources.get(source)!,
      ),
    );
    const layout = {
      outDir: relative(at(String(options.outDir))),
      rootDir: relative(at(String(options.rootDir))),
    };
    const known = new Map<string, string>();
    try {
      const previous = JSON.parse(fs.readFileSync(buildInfo, "utf8")) as {
        version: string;
        fileNames: string[];
        fileInfos: string[];
        affectedFilesPendingEmit?: number[];
        options: typeof layout;
      };
      if (
        previous.version === AuthoredCompiler.VERSION &&
        path.resolve(directory, previous.options.outDir) ===
          at(String(options.outDir)) &&
        path.resolve(directory, previous.options.rootDir) ===
          at(String(options.rootDir))
      )
        previous.fileNames.forEach((name, index) => {
          if (previous.affectedFilesPendingEmit?.includes(index + 1) !== true)
            known.set(
              path.resolve(directory, name),
              previous.fileInfos[index]!,
            );
        });
    } catch {
      // The first build of this directory.
    }
    const moved: number[] = [];
    names.forEach((source, index) => {
      if (known.get(source) === versions[index]) return;
      const output = outputOf(source);
      if (!outputs.has(output)) return;
      if (!emits) {
        moved.push(index + 1);
        return;
      }
      for (const file of [output, `${output}.map`])
        if (outputs.has(file)) place(file, outputs.get(file)!);
    });
    place(
      buildInfo,
      JSON.stringify({
        version: AuthoredCompiler.VERSION,
        fileNames: names.map(relative),
        fileInfos: versions,
        ...(moved.length === 0 ? {} : { affectedFilesPendingEmit: moved }),
        options: layout,
      }),
    );
    return written;
  }
}

export namespace AuthoredCompiler {
  /** The version the installed package and the build information state. */
  export const VERSION = "7.1.0";

  /** Flags by name; a flag without a value is `"true"`, and the last wins. */
  export function parse(args: readonly string[]): Map<string, string> {
    const flags = new Map<string, string>();
    for (let index = 0; index < args.length; index++) {
      const name = args[index]!;
      const value = args[index + 1];
      if (value === undefined || value.startsWith("-")) flags.set(name, "true");
      else {
        flags.set(name, value);
        index++;
      }
    }
    return flags;
  }

  interface IConfiguration {
    extends?: string;
    compilerOptions?: Record<string, unknown>;
    files?: string[];
    include?: string[];
  }

  /** The config with the options of the one it extends below its own. */
  export function configuration(file: string): IConfiguration {
    const own = JSON.parse(fs.readFileSync(file, "utf8")) as IConfiguration;
    if (own.extends === undefined) return own;
    const base = configuration(path.resolve(path.dirname(file), own.extends));
    return {
      ...base,
      ...own,
      compilerOptions: { ...base.compilerOptions, ...own.compilerOptions },
    };
  }

  /** The files `files` names and those below each `include` directory. */
  export function roots(file: string, project: IConfiguration): string[] {
    const directory = path.dirname(file);
    const found = (project.files ?? []).map((name) =>
      path.resolve(directory, name),
    );
    const walk = (current: string): void => {
      if (!fs.existsSync(current)) return;
      for (const entry of fs
        .readdirSync(current, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : 1)))
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules")
            walk(path.join(current, entry.name));
        } else if (/\.tsx?$/.test(entry.name)) {
          const source = path.join(current, entry.name);
          // Of two spellings of one module, only the preferred one is a root.
          if (
            !/\.tsx$/.test(source) ||
            !fs.existsSync(source.replace(/x$/, ""))
          )
            found.push(source);
        }
    };
    for (const name of project.include ??
      (project.files === undefined ? ["."] : []))
      walk(path.resolve(directory, name));
    return [...new Set(found)];
  }

  /** Find a module as the resolver does, tracing every question it asks. */
  export function resolve(
    from: string,
    specifier: string,
    trace: string[],
  ): string | undefined {
    trace.push(
      `======== Resolving module '${specifier}' from '${from}'. ========`,
    );
    const exists = (file: string): boolean => {
      const found = fs.existsSync(file);
      trace.push(
        found
          ? `File '${file}' exists - use it as a name resolution result.`
          : `File '${file}' does not exist.`,
      );
      return found;
    };
    const settle = (file: string | undefined): string | undefined => {
      if (file === undefined) {
        trace.push(
          `======== Module name '${specifier}' was not resolved. ========`,
        );
        return undefined;
      }
      const physical = fs.realpathSync.native(file);
      trace.push(
        `Resolving real path for '${file}', result '${physical}'.`,
        `======== Module name '${specifier}' was successfully resolved to '${physical}'. ========`,
      );
      return physical;
    };
    if (specifier.startsWith(".")) {
      const base = path.resolve(path.dirname(from), specifier);
      return settle(
        [".ts", ".tsx", ".d.ts"]
          .map((extension) => base + extension)
          .find(exists),
      );
    }
    for (let directory = path.dirname(from); ; ) {
      const modules = path.join(directory, "node_modules");
      if (!fs.existsSync(modules))
        trace.push(
          `Directory '${modules}' does not exist, skipping all lookups in it.`,
        );
      else {
        const manifest = path.join(modules, specifier, "package.json");
        if (fs.existsSync(manifest)) {
          trace.push(`Found 'package.json' at '${manifest}'.`);
          const { types } = JSON.parse(fs.readFileSync(manifest, "utf8")) as {
            types?: string;
          };
          const file = path.join(path.dirname(manifest), types ?? "index.d.ts");
          if (exists(file)) return settle(file);
        } else trace.push(`File '${manifest}' does not exist.`);
      }
      const parent = path.dirname(directory);
      if (parent === directory) return settle(undefined);
      directory = parent;
    }
  }

  /** The module format the nearest manifest gives a file. */
  export function format(file: string): string {
    for (let directory = path.dirname(file); ; ) {
      const manifest = path.join(directory, "package.json");
      if (fs.existsSync(manifest))
        return (
          JSON.parse(fs.readFileSync(manifest, "utf8")) as {
            type?: string;
          }
        ).type === "module"
          ? "esm"
          : "commonjs";
      const parent = path.dirname(directory);
      if (parent === directory) return "commonjs";
      directory = parent;
    }
  }

  export function digest(text: string): string {
    return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
  }
}
