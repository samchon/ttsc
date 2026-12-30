import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { SourcePluginWorkspace } from "../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { nextFilesystemTick } from "../../../utils/src/internal/nextFilesystemTick";
import { AuthoredDescriptorEvaluator } from "./AuthoredDescriptorEvaluator";
import { answerCommands } from "./answerCommands";

/**
 * Answer the Go queries of a source plugin load without starting a process.
 *
 * The product hands every Go command to the launch owner of its synchronous
 * task (`answerCommands`). A case installs this owner to prove what the product
 * decides from an answer: what it keeps, what it asks again and what it
 * refuses. The tool file and its SDK exist on disk, because the product
 * identifies both by their bytes and metadata, but nothing executes them.
 *
 * This is the one place that holds how Go words its answers, so a change of its
 * formats has one spot to follow. It covers only the syntax the cases write.
 */
export class AuthoredGoTool {
  /** Every command answered so far, as its arguments. */
  public readonly commands: string[][] = [];

  /** Absolute path of the tool file. */
  public readonly binary: string;

  /**
   * Answer one query in place of the default, or change the disk before it.
   * `undefined` leaves the default answer.
   */
  public reply: (
    query: answerCommands.ICommand,
  ) => answerCommands.IReply | undefined = () => undefined;

  /** What `go env` reports for a name no variable or settings file carries. */
  public readonly defaults: Record<string, string>;

  /** The module every build gets in place of ttsc's own overlay, if any. */
  private overlay: string | undefined;

  /** The file that stands for the Node of a load, if any. */
  private node: string | undefined;

  /**
   * Install the tool at `<sdk>/bin/go`.
   *
   * @param sdk GOROOT of the tool, created when absent.
   * @param version What the tool reports as `GOVERSION`.
   */
  public constructor(
    public readonly sdk: string,
    version: string = "go1.27.0",
  ) {
    this.binary = AuthoredGoTool.install(sdk);
    this.defaults = { GOROOT: sdk, GOVERSION: version };
  }

  /** Write an SDK layout the product accepts and return its tool file. */
  public static install(sdk: string, bytes: string = "authored go"): string {
    for (const component of ["bin", "src/runtime"])
      fs.mkdirSync(path.join(sdk, component), { recursive: true });
    const file = path.join(
      sdk,
      "bin",
      process.platform === "win32" ? "go.exe" : "go",
    );
    fs.writeFileSync(file, bytes);
    fs.chmodSync(file, 0o755);
    return file;
  }

  /**
   * Let the last write age past the clock tick of the filesystem. A record
   * store proves bytes from metadata only when a file it writes now is later.
   */
  public static settle(): void {
    nextFilesystemTick();
  }

  /**
   * Give every build of this tool a one-file ttsc module in place of ttsc's own
   * overlay, which is some hundred files per build. A case that judges what a
   * load builds calls this before it settles. The host ttsc itself links
   * plugins into still builds from its real source.
   */
  public authorOverlay(): void {
    this.overlay = path.join(path.dirname(this.sdk), "ttsc-overlay");
    fs.mkdirSync(this.overlay);
    fs.writeFileSync(
      path.join(this.overlay, "go.mod"),
      "module github.com/samchon/ttsc/packages/ttsc\n",
    );
  }

  /**
   * Write a small file that stands for the Node of a load, and return its path.
   *
   * A load with a record store identifies its Node by the bytes of the
   * executable. The running one is some hundred megabytes, which every case
   * with a fresh store would read again. This tool answers what the load asks
   * the file about itself. A case calls this before it settles.
   */
  public authorNode(): string {
    this.node = path.join(path.dirname(this.sdk), "authored-node");
    fs.writeFileSync(this.node, "authored node", { mode: 0o755 });
    return this.node;
  }

  /** Run one synchronous task whose Go commands this tool answers. */
  public run<T>(task: () => T): T {
    const { overlay } = this;
    const { findTtscOverlayDirs } = SourcePluginWorkspace;
    if (overlay !== undefined)
      Object.assign(SourcePluginWorkspace, {
        findTtscOverlayDirs: () => [overlay],
      });
    try {
      return answerCommands((query) => {
        if (query.binary === this.node && query.args[0] === "-e")
          return AuthoredDescriptorEvaluator.runtime(query.binary);
        this.commands.push([...query.args]);
        return this.reply(query) ?? this.answer(query);
      }, task);
    } finally {
      Object.assign(SourcePluginWorkspace, { findTtscOverlayDirs });
    }
  }

  /** Run a task and report the Go subcommands it started, in order. */
  public record<T>(task: () => T): { commands: string[]; value: T } {
    const start = this.commands.length;
    const value = this.run(task);
    return {
      commands: this.commands.slice(start).map((args) => args[0]!),
      value,
    };
  }

  /** The default answer of one query. */
  public answer(query: answerCommands.ICommand): answerCommands.IReply {
    const settings = AuthoredGoTool.settings(query);
    const value = (name: string): string =>
      SidecarEnvironment.read(query.env, name) ||
      settings.values[name] ||
      this.defaults[name] ||
      "";
    const toolchain = value("GOTOOLCHAIN");
    if (toolchain.includes("invalid"))
      return { status: 1, stderr: `go: invalid GOTOOLCHAIN "${toolchain}"\n` };
    const [name, ...rest] = query.args;
    if (name === "env") {
      const read = (key: string): string =>
        key === "GOENV" ? settings.file : value(key);
      return rest[0] === "-json"
        ? {
            stdout: JSON.stringify(
              Object.fromEntries(rest.slice(1).map((key) => [key, read(key)])),
            ),
          }
        : { stdout: `${rest.map(read).join("\n")}\n` };
    }
    if (name === "mod" && rest[0] === "edit" && rest[1] === "-json")
      return AuthoredGoTool.manifest(fs.readFileSync(rest[2]!));
    if (
      name === "mod" &&
      rest[0] === "edit" &&
      rest.length > 1 &&
      rest.slice(1).every((flag) => flag.startsWith("-replace="))
    ) {
      const file = path.join(query.cwd, "go.mod");
      let lines = fs.readFileSync(file, "utf8").split("\n");
      for (const flag of rest.slice(1)) {
        const [, old, next] = /^-replace=(.+?)=(.+)$/.exec(flag)!;
        lines = lines.filter((line) => !line.startsWith(`replace ${old} `));
        lines.push(`replace ${old} => ${next}`, "");
      }
      fs.writeFileSync(file, lines.join("\n"));
      return {};
    }
    if (name === "work" && rest[0] === "use") return {};
    if (name === "list")
      return {
        stdout: rest
          .filter((argument) => !argument.startsWith("-"))
          .map((entry) =>
            JSON.stringify(
              AuthoredGoTool.select(
                path.resolve(query.cwd, entry),
                value("GOFLAGS"),
              ),
            ),
          )
          .join("\n"),
      };
    return assert.fail(`no authored answer for go ${query.args.join(" ")}`);
  }
}

export namespace AuthoredGoTool {
  /** Where the user settings file lies, as Go locates it, and its values. */
  export function settings(
    query: Pick<answerCommands.ICommand, "cwd" | "env">,
  ): {
    file: string;
    values: Record<string, string>;
  } {
    const read = (name: string): string | undefined =>
      SidecarEnvironment.read(query.env, name) || undefined;
    const home = read("HOME") ?? "";
    const file =
      read("GOENV") ??
      path.join(
        process.platform === "win32"
          ? (read("APPDATA") ?? "")
          : process.platform === "darwin"
            ? path.join(home, "Library", "Application Support")
            : (read("XDG_CONFIG_HOME") ?? path.join(home, ".config")),
        "go",
        "env",
      );
    let text = "";
    if (file !== "off")
      try {
        // Joined as text: the system resolves a link before its parent.
        text = fs.readFileSync(
          path.isAbsolute(file) ? file : `${query.cwd}${path.sep}${file}`,
          "utf8",
        );
      } catch (error) {
        // Go takes a file it cannot read for an empty one, a folder and a path
        // below a regular file included.
        assert.match(
          (error as NodeJS.ErrnoException).code ?? "",
          /^(?:EISDIR|ENOENT|ENOTDIR)$/,
        );
      }
    return {
      file,
      values: Object.fromEntries(
        [...text.matchAll(/^(\w+)=(.*)$/gm)].map(([, name, value]) => [
          name!,
          value!,
        ]),
      ),
    };
  }

  /** `go mod edit -json` for one directive per line. */
  export function manifest(bytes: Buffer): answerCommands.IReply {
    const json: {
      Module?: { Path: string };
      Replace?: { Old: { Path: string }; New: { Path: string } }[];
    } = {};
    for (const line of bytes.toString("utf8").split(/\r?\n/)) {
      const words = line
        .replace(/\/\/.*$/, "")
        .trim()
        .split(/\s+/);
      const module = (path: string, version?: string) => ({
        Path: path,
        ...(version === undefined ? {} : { Version: version }),
      });
      const arrow = words.indexOf("=>");
      if (words[0] === "module") json.Module = { Path: words[1]! };
      else if (words[0] === "replace" && arrow > 1)
        (json.Replace ??= []).push({
          Old: module(words[1]!, arrow === 3 ? words[2] : undefined),
          New: module(words[arrow + 1]!, words[arrow + 2]),
        });
      else if (!["", "go", "require", "toolchain"].includes(words[0]!))
        return {
          status: 1,
          stderr: `go: errors parsing go.mod: unknown directive: ${words[0]}\n`,
        };
    }
    return { stdout: JSON.stringify(json) };
  }

  /** `go list` of one directory; a file may demand one build tag. */
  export function select(directory: string, flags: string): object {
    const Dir = fs.realpathSync.native(directory);
    const tags = /-tags=(\S+)/.exec(flags)?.[1]?.split(",") ?? [];
    const files = fs
      .readdirSync(Dir)
      .filter((name) => name.endsWith(".go"))
      .map((name) => ({
        name,
        text: fs.readFileSync(path.join(Dir, name), "utf8"),
      }))
      .filter(({ text }) => {
        const tag = /^\/\/go:build (\w+)$/m.exec(text)?.[1];
        return tag === undefined || tags.includes(tag);
      });
    return files.length === 0
      ? { Dir, Error: { Err: `no Go files in ${Dir}` } }
      : {
          Dir,
          Name: /^package (\w+)$/m.exec(files[0]!.text)?.[1],
          GoFiles: files.map(({ name }) => name),
        };
  }
}
