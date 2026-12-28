import path from "node:path";

import type { EditorClient } from "../../../../packages/vscode/src/EditorClient";
import { createExtension } from "../../../../packages/vscode/src/createExtension";

type Props = Parameters<typeof createExtension<EditorClient>>[0];

/**
 * An editor in memory for the extension: a test sets its documents, folders and
 * settings, fires its events and reads what the extension did.
 */
export class AuthoredEditor {
  /** Messages, edits, watchers and client lifetimes in order. */
  public readonly log: string[] = [];
  public readonly clients: AuthoredEditor.Client[] = [];
  public documents: AuthoredEditor.Document[] = [];
  public folders: string[] = [];
  public active: AuthoredEditor.Document | undefined;

  /** `ttsc.serverPath` by project root. */
  public readonly serverPaths = new Map<string, string>();

  /** What `applyEdit` answers. */
  public applies = true;

  /** Whether the next clients can be created. */
  public creates = true;

  /** Whether the next clients become ready. */
  public starts = true;

  /** Whether a running client ends when it is stopped. */
  public stops = true;

  /** Commands, listeners and channels that the extension left behind. */
  public readonly undisposed = new Set<string>();

  /** What a client answers to `workspace/executeCommand`. */
  public answer: () => Promise<unknown> = async () => null;

  /** Tasks that wait for time to pass, with their delays. */
  public readonly timers = new Map<() => void, number>();

  /** The project folder of every discovery that read the disk, in order. */
  public readonly discoveries: string[] = [];

  private readonly commands = new Map<
    string,
    (argument?: unknown) => Promise<void>
  >();
  private readonly events = new Map<string, (event: unknown) => void>();
  private subscriptions: { dispose: () => void }[] = [];
  private readonly extension: ReturnType<typeof createExtension>;

  /** With the clock of the editor, `timers` stays empty and real time passes. */
  public constructor(clock: "authored" | "editor" = "authored") {
    this.extension = createExtension<EditorClient>({
      editor: this.api() as unknown as Props["editor"],
      createClient: (name, server, options) => {
        if (!this.creates) throw new Error("no client");
        const client = new AuthoredEditor.Client(this, name, server, options);
        this.clients.push(client);
        return client as unknown as EditorClient;
      },
      ...(clock === "authored" && {
        schedule: (task: () => void, delay: number) => {
          this.timers.set(task, delay);
          return () => void this.timers.delete(task);
        },
      }),
    });
  }

  public async activate(): Promise<void> {
    const context = { subscriptions: this.subscriptions };
    await this.extension.activate(
      context as unknown as Parameters<typeof this.extension.activate>[0],
    );
    await this.settle();
  }

  /** The editor disposes the subscriptions after the extension ended. */
  public async deactivate(): Promise<void> {
    await this.extension.deactivate();
    for (const subscription of this.subscriptions.splice(0))
      subscription.dispose();
  }

  /** Run a registered command. */
  public async command(name: string, argument?: unknown): Promise<void> {
    await this.commands.get(name)!(argument);
    await this.settle();
  }

  /** Fire an event of `workspace` or `window` and let its work finish. */
  public async fire(name: string, event: unknown): Promise<void> {
    this.events.get(name)!(event);
    await this.settle();
  }

  /** Let the time of every waiting task pass and its work finish. */
  public async expire(): Promise<void> {
    for (const task of [...this.timers.keys()]) {
      this.timers.delete(task);
      task();
    }
    await this.settle();
  }

  /** Take the log, so the next step starts with an empty one. */
  public take(): string[] {
    return this.log.splice(0);
  }

  /** The roots of the clients that were launched and not stopped. */
  public running(): string[] {
    return this.clients
      .filter((client) => client.state === "running")
      .map((client) => client.name)
      .sort();
  }

  /** Every step is a microtask, so all of them end before the next turn. */
  private settle(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
  }

  private api(): object {
    const disposable = (name: string) => {
      this.undisposed.add(name);
      return { dispose: () => void this.undisposed.delete(name) };
    };
    const register = (name: string) => (listener: (event: unknown) => void) => {
      this.events.set(name, listener);
      return disposable(name);
    };
    const show = (level: string) => (message: string) => {
      this.log.push(`${level}: ${message}`);
      return Promise.resolve(undefined);
    };
    const folderOf = (root: string, index: number) => ({
      index,
      name: path.basename(root),
      uri: AuthoredEditor.Uri.file(root),
    });
    const editor = this;
    return {
      Range: AuthoredEditor.Range,
      RelativePattern: AuthoredEditor.RelativePattern,
      Uri: AuthoredEditor.Uri,
      WorkspaceEdit: AuthoredEditor.WorkspaceEdit,
      commands: {
        registerCommand: (
          name: string,
          run: (argument?: unknown) => Promise<void>,
        ) => {
          this.commands.set(name, run);
          return disposable(name);
        },
      },
      window: {
        get activeTextEditor() {
          return editor.active && { document: editor.active };
        },
        showErrorMessage: show("error"),
        showInformationMessage: show("info"),
        showWarningMessage: show("warning"),
        createOutputChannel: (name: string) => ({
          appendLine: (line: string) => this.log.push(`trace: ${line}`),
          ...disposable(name),
        }),
        onDidChangeActiveTextEditor: register("active"),
      },
      workspace: {
        get workspaceFolders() {
          return editor.folders.map(folderOf);
        },
        get textDocuments() {
          return editor.documents;
        },
        getWorkspaceFolder: (uri: AuthoredEditor.Uri) =>
          this.folders
            .map(folderOf)
            .find((folder) =>
              uri.fsPath.startsWith(folder.uri.fsPath + path.sep),
            ),
        // Every discovery asks for the server path of the project it found.
        getConfiguration: (_section: string, uri: AuthoredEditor.Uri) => {
          this.discoveries.push(path.basename(uri.fsPath));
          return {
            get: (_name: string, otherwise: string) =>
              this.serverPaths.get(uri.fsPath) ?? otherwise,
          };
        },
        createFileSystemWatcher: (pattern: AuthoredEditor.RelativePattern) => ({
          dispose: () =>
            this.log.push(
              `unwatch ${path.basename(pattern.base)}/${pattern.pattern}`,
            ),
        }),
        applyEdit: async (edit: AuthoredEditor.WorkspaceEdit) => {
          for (const [uri, edits] of edit.entries())
            this.log.push(
              `edit ${path.basename(uri.fsPath)} ${edits.join(" ")}`,
            );
          return this.applies;
        },
        onDidOpenTextDocument: register("open"),
        onDidCloseTextDocument: register("close"),
        onDidChangeWorkspaceFolders: register("folders"),
        onDidChangeConfiguration: register("configuration"),
      },
    };
  }
}
export namespace AuthoredEditor {
  /** The part of a text document that the extension reads. */
  export interface Document {
    uri: Uri;
    languageId: string;
    isDirty: boolean;
  }

  /**
   * A URI as the editor spells it: a lower-case drive letter, and every
   * character of a path segment encoded.
   */
  export class Uri {
    private constructor(
      public readonly scheme: string,
      public readonly fsPath: string,
    ) {}

    public static file(location: string): Uri {
      return new Uri(
        "file",
        path
          .normalize(location)
          .replace(/^[A-Z]:/, (drive) => drive.toLowerCase()),
      );
    }

    public static parse(value: string): Uri {
      const [, scheme, location] = /^([a-z]+):(.*)$/i.exec(value)!;
      if (scheme!.toLowerCase() !== "file") return new Uri(scheme!, location!);
      const decoded = decodeURIComponent(location!.replace(/^\/\//, ""));
      return Uri.file(decoded.replace(/^\/(?=[a-z]:)/i, ""));
    }

    public toString(): string {
      if (this.scheme !== "file") return `${this.scheme}:${this.fsPath}`;
      const segments = this.fsPath.split(path.sep).map(encodeURIComponent);
      return `file://${segments[0] === "" ? "" : "/"}${segments.join("/")}`;
    }
  }

  /** Zero-based positions of an edit. */
  export class Range {
    private readonly positions: number[];

    public constructor(...positions: number[]) {
      this.positions = positions;
    }

    public toString(): string {
      return this.positions.join(":");
    }
  }

  /** A glob below one directory. */
  export class RelativePattern {
    public constructor(
      public readonly base: string,
      public readonly pattern: string,
    ) {}
  }

  /** Text replacements by document. */
  export class WorkspaceEdit {
    private readonly edits: [Uri, string[]][] = [];

    public replace(uri: Uri, range: Range, text: string): void {
      this.edits.push([uri, [`${range} ${JSON.stringify(text)}`]]);
    }

    public entries(): [Uri, string[]][] {
      return this.edits;
    }
  }

  /** A language client without a server. */
  export class Client {
    public state: "created" | "running" | "failed" | "stopped" = "created";
    public readonly starting = undefined;
    public readonly requests: unknown[] = [];
    public readonly notifications = new Map<string, () => void>();
    public expectedRestarts = 0;

    public constructor(
      private readonly editor: AuthoredEditor,
      public readonly name: string,
      public readonly server: Parameters<Props["createClient"]>[1],
      public readonly options: Parameters<Props["createClient"]>[2],
    ) {}

    public readonly protocol2CodeConverter = {
      asWorkspaceEdit: async (protocol: {
        changes?: Record<string, { newText: string }[]>;
      }) => {
        if (protocol.changes === undefined) return undefined;
        const edit = new WorkspaceEdit();
        for (const [uri, edits] of Object.entries(protocol.changes))
          for (const { newText } of edits)
            edit.replace(Uri.parse(uri), new Range(0, 0, 0, 0), newText);
        return edit;
      },
    };

    public async launch(): Promise<void> {
      this.state = this.editor.starts ? "running" : "failed";
      if (this.editor.starts) return;
      // A server needs longer to fail than a plan to finish.
      await new Promise((resolve) => setImmediate(resolve));
      throw new Error("no compiler");
    }

    public retire(): void {}

    public async stop(): Promise<void> {
      if (!this.editor.stops) throw new Error("no end");
      this.state = "stopped";
      this.editor.log.push(`stop ${this.name}`);
    }

    public expectPluginSelectionRestart(): void {
      this.expectedRestarts++;
    }

    public onNotification(method: string, handler: () => void): void {
      this.notifications.set(method, handler);
    }

    public sendRequest(method: string, params: unknown): Promise<unknown> {
      this.requests.push([method, params]);
      return this.editor.answer();
    }
  }
}
