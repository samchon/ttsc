import * as path from "node:path";
import type * as vscode from "vscode";
import type {
  LanguageClientOptions,
  ServerOptions,
} from "vscode-languageclient/node";

import type { ClientEntry } from "./ClientEntry";
import { ClientRegistry } from "./ClientRegistry";
import type { ClientRegistryOptions } from "./ClientRegistryOptions";
import type { EditorClient } from "./EditorClient";
import type { ResolutionCandidate } from "./ResolutionCandidate";
import {
  type NormalizedTextEdit,
  collectWorkspaceEditChanges,
  commandArgumentsContainDirtyURI,
  shouldApplyCommandWorkspaceEdit,
  workspaceEditChangesTouchDirtyURI,
} from "./commandEdits";
import { resolveWithDirectoryMemo } from "./resolveWithDirectoryMemo";
import {
  createDocumentSelectorPattern,
  createResolutionCandidates,
  createServerExecutable,
  createServerRootPathIdentityContext,
  executeCommandIDPrefix,
  filterNonOverlappingCandidates,
  isPathInsideRoot,
  planNonOverlappingClientRoots,
  resolveTtscServerLauncher,
  rootKey,
  rootsInsideRemovedWorkspace,
  rootsToStopForPlan,
  rootsToStopForTarget,
  selectDeepestRootForPath,
} from "./serverResolution";

type FileSystemWatcher = vscode.FileSystemWatcher;
type LogOutputChannel = vscode.LogOutputChannel;
type Uri = vscode.Uri;
type WorkspaceEdit = vscode.WorkspaceEdit;
type WorkspaceFolder = vscode.WorkspaceFolder;

type ServerLaunchSpec = {
  candidate: ResolutionCandidate;
  cwd: string;
  id: string;
  launcher: string;
  name: string;
  /** Version of the installed launcher, empty for a configured path. */
  version: string;
  workspaceFolder: WorkspaceFolder;
};

const METHOD_PLUGIN_SELECTION_CHANGED = "ttsc/pluginSelectionChanged";

/** Two seconds until the client library ends the process, and a reserve. */
const STOP_TIMEOUT = 5_000;

/**
 * One server covers a look into another project and back. Each holds a loaded
 * Program, which can take gigabytes, so no second one is kept.
 */
const IDLE_LIMIT = 1;
const IDLE_TIMEOUT = 5 * 60_000;

/**
 * Create the extension over an editor and a language client.
 *
 * The extension's entry passes the `vscode` module, which exists only inside
 * the editor. Every decision is here, so a test can pass its own editor.
 *
 * One serialized queue prevents overlapping root plans. It does not wait for
 * servers to become ready, so one stuck start blocks neither the other roots
 * nor the restart command.
 *
 * A project whose last document closed keeps its server for a while, unless its
 * root overlaps a project in use, whose documents both servers would answer. If
 * ttsc was upgraded meanwhile, its next document starts the new version.
 *
 * An editor event reads the project of the active document from disk and keeps
 * the known projects of the other open directories. A different answer for the
 * active one shows that the disk changed, so then all are read again.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The editor, the client and the clock are parameters, so no module or
 *   global is replaced to observe a decision.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One closure owns the registry, the trace channel and the warning history
 *   of an activation. Root planning, client lifetime and edit rules stay with
 *   their named helpers.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Reconciliation sorts d open documents and plans r roots in O(d log d +
 *   r squared) local work beyond project discovery.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Documents of one directory share one discovery result, which later events
 *   reuse while the active document's own discovery repeats its answer. One
 *   client serves every document of its root and outlives a short absence.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The context owns subscriptions and the trace channel; the registry owns
 *   clients and their watchers; known projects are those of open documents;
 *   deactivation closes the registry and clears the state.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Disk-backed commands reject unsaved targets before sending and before
 *   applying results, and server failures reach the user.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   File URIs use Uri.fsPath for Node resolution, and shared root identity
 *   handles native aliases.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc states why the editor is a parameter and what the queue orders;
 *   each helper documents its own rule.
 */
export function createExtension<C extends EditorClient>(props: {
  editor: Pick<
    typeof vscode,
    | "Range"
    | "RelativePattern"
    | "Uri"
    | "WorkspaceEdit"
    | "commands"
    | "window"
    | "workspace"
  >;
  createClient: (
    name: string,
    serverOptions: ServerOptions,
    clientOptions: LanguageClientOptions,
  ) => C;
  schedule?: ClientRegistryOptions["schedule"];
}): {
  activate: (context: vscode.ExtensionContext) => Promise<void>;
  deactivate: () => Promise<void>;
} {
  const {
    Range,
    RelativePattern,
    Uri,
    WorkspaceEdit,
    commands,
    window,
    workspace,
  } = props.editor;
  let registry: ClientRegistry<C> | undefined;
  let sharedTraceChannel: LogOutputChannel | undefined;
  const warnedRelativeServerPaths = new Set<string>();
  /** Projects of the open documents by directory, from the latest plan. */
  let discovered = new Map<string, ServerLaunchSpec | undefined>();

  /**
   * Resolve the ttscserver launcher the extension should spawn. The extension
   * intentionally ships no binary of its own: every project already owns a ttsc
   * version that pins the right shim of tsgo, so the extension just discovers
   * the workspace's installed launcher.
   *
   * Resolution order:
   *
   * 1. `ttsc.serverPath` setting (absolute path, used verbatim).
   * 2. Resolve `ttsc/package.json` from the active text editor's directory and
   *    each workspace folder, then use that exported anchor to locate
   *    `bin.ttscserver`.
   *
   * No bare-module fallback: the VSIX bundle ships nothing under
   * `node_modules/ttsc` (the extension declares ttsc as a devDependency for
   * types and for the `ttsc/path-identity` source that esbuild bundles into
   * `lib/extension.js`), so the fallback would always fail with an opaque
   * "Cannot find module" inside vscode-languageclient. An empty result lets
   * `activate` surface a clean, actionable message.
   */
  function resolveServerLaunchSpecs(
    identities: ReturnType<
      typeof createServerRootPathIdentityContext
    > = createServerRootPathIdentityContext(),
  ): ServerLaunchSpec[] {
    const candidates = filterNonOverlappingCandidates(
      collectResolutionCandidates(identities),
    );
    return createServerLaunchSpecs(candidates, identities);
  }

  function createServerLaunchSpecs(
    candidates: readonly ResolutionCandidate[],
    identities: ReturnType<
      typeof createServerRootPathIdentityContext
    > = createServerRootPathIdentityContext(),
  ): ServerLaunchSpec[] {
    const specs: ServerLaunchSpec[] = [];
    const seen = new Set<string>();

    for (const candidate of candidates) {
      const key = rootKey(candidate.cwd, process.platform, identities);
      if (seen.has(key)) {
        continue;
      }
      const config = workspace.getConfiguration(
        "ttsc",
        Uri.file(candidate.cwd),
      );
      const explicit = config.get<string>("serverPath", "").trim();
      const configured = resolveConfiguredServerPath(
        explicit,
        candidate.cwd,
        identities,
      );
      const server =
        configured === undefined
          ? resolveTtscServerLauncher(candidate.resolveFrom)
          : { launcher: configured, version: "" };
      if (!server) {
        continue;
      }
      seen.add(key);
      specs.push({
        candidate,
        cwd: candidate.cwd,
        id: key,
        ...server,
        name: `ttsc (${path.basename(candidate.cwd)})`,
        workspaceFolder: workspaceFolderFor(
          candidate.cwd,
          specs.length,
          identities,
        ),
      });
    }
    return specs;
  }

  function resolveConfiguredServerPath(
    configuredPath: string,
    cwd: string,
    identities: ReturnType<typeof createServerRootPathIdentityContext>,
  ): string | undefined {
    if (!configuredPath) {
      return undefined;
    }
    if (path.isAbsolute(configuredPath)) {
      return configuredPath;
    }
    const key = `${rootKey(cwd, process.platform, identities)}\0${configuredPath}`;
    if (!warnedRelativeServerPaths.has(key)) {
      warnedRelativeServerPaths.add(key);
      window.showWarningMessage(
        `ttsc.serverPath must be an absolute path; ignoring ${configuredPath}.`,
      );
    }
    return undefined;
  }

  /**
   * Resolve the launch spec that serves one file, reusing an earlier answer for
   * the same module-resolution directory and workspace root.
   *
   * The memo belongs to one reconciliation. `known` holds the answers of the
   * previous one that still stand; what neither has is read from disk.
   */
  function resolveServerLaunchSpecForUri(
    uri: Uri,
    memo: Map<string, ServerLaunchSpec | undefined> = new Map(),
    known: ReadonlyMap<string, ServerLaunchSpec | undefined> = new Map(),
    identities: ReturnType<
      typeof createServerRootPathIdentityContext
    > = createServerRootPathIdentityContext(),
  ): ServerLaunchSpec | undefined {
    if (uri.scheme !== "file") return undefined;
    const folder = workspace.getWorkspaceFolder(uri);
    const activeWorkspaceRoot =
      folder?.uri.scheme === "file" ? folder.uri.fsPath : undefined;
    const memoKey = `${path.dirname(uri.fsPath)}\0${activeWorkspaceRoot ?? ""}`;
    return resolveWithDirectoryMemo(memoKey, memo, () =>
      known.has(memoKey)
        ? known.get(memoKey)
        : createServerLaunchSpecs(
            createResolutionCandidates(
              {
                activeFile: uri.fsPath,
                activeWorkspaceRoot,
              },
              identities,
            ),
            identities,
          )[0],
    );
  }

  function createServerOptions(
    launcher: string,
    candidate: ResolutionCandidate,
  ): ServerOptions {
    // `ServerExecutable.options` carries the Node-only `windowsVerbatimArguments`
    // flag that `ExecutableOptions` does not declare; the client forwards it to
    // `child_process.spawn` verbatim, so it is structurally compatible here.
    return createServerExecutable(launcher, candidate);
  }

  function workspaceFolderFor(
    root: string,
    index: number,
    identities: ReturnType<typeof createServerRootPathIdentityContext>,
  ): WorkspaceFolder {
    const targetKey = rootKey(root, process.platform, identities);
    const folder = workspace.workspaceFolders?.find(
      (candidate) =>
        candidate.uri.scheme === "file" &&
        rootKey(candidate.uri.fsPath, process.platform, identities) ===
          targetKey,
    );
    if (folder) {
      return folder;
    }
    return {
      index,
      name: path.basename(root),
      uri: Uri.file(root),
    };
  }

  /**
   * Build the list of candidate project roots used for module resolution and
   * server cwd selection. The active document takes priority so a nested
   * package in a multi-root workspace resolves its own ttsc install, but the
   * server cwd is the nearest tsconfig/jsconfig root rather than the document's
   * `src/` directory.
   */
  function collectResolutionCandidates(
    identities?: ReturnType<typeof createServerRootPathIdentityContext>,
  ) {
    const active = window.activeTextEditor?.document.uri;
    const activeFolder =
      active?.scheme === "file"
        ? workspace.getWorkspaceFolder(active)
        : undefined;
    const activeWorkspaceRoot =
      activeFolder?.uri.scheme === "file" ? activeFolder.uri.fsPath : undefined;
    const workspaceRoots = (workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === "file")
      .map((folder) => folder.uri.fsPath);
    return createResolutionCandidates(
      {
        activeFile: active?.scheme === "file" ? active.fsPath : undefined,
        activeWorkspaceRoot,
        workspaceRoots,
      },
      identities,
    );
  }

  /**
   * Build the `vscode-languageclient` options that configure which documents
   * the client handles and how it synchronises configuration with the server.
   *
   * Vscode-languageclient 10 uses the channel's log level and structured trace
   * methods, so the shared trace sink must be a `LogOutputChannel`.
   */
  function buildClientOptions(
    traceChannel: LogOutputChannel,
    spec: ServerLaunchSpec,
    watcher: FileSystemWatcher,
  ): LanguageClientOptions {
    // vscode-languageclient types this as the protocol string pattern, but the
    // value is passed through to VS Code's DocumentFilter where RelativePattern is
    // supported and keeps roots with glob metacharacters literal.
    const pattern = createDocumentSelectorPattern(
      RelativePattern,
      spec.cwd,
    ) as unknown as string;
    const commandPrefix = executeCommandIDPrefix(spec.cwd);
    return {
      documentSelector: [
        { scheme: "file", language: "typescript", pattern },
        { scheme: "file", language: "typescriptreact", pattern },
        { scheme: "file", language: "javascript", pattern },
        { scheme: "file", language: "javascriptreact", pattern },
      ],
      synchronize: {
        fileEvents: watcher,
        configurationSection: "ttsc",
      },
      middleware: {
        executeCommand: async (command, args, next) => {
          const shouldApplyEdit = shouldApplyCommandWorkspaceEdit(
            command,
            commandPrefix,
          );
          if (shouldApplyEdit && commandArgumentsContainDirtyDocument(args)) {
            showDiskBackedCommandWarning();
            return null;
          }
          const result = await next(command, args);
          if (shouldApplyEdit) {
            await applyCommandWorkspaceEdit(command, result, args);
          }
          return result;
        },
      },
      // Ends the process without a message; the registry reports the failure.
      initializationFailedHandler: () => false,
      outputChannelName: "ttsc",
      traceOutputChannel: traceChannel,
      workspaceFolder: spec.workspaceFolder,
    };
  }

  async function executeServerCommand(
    command: string,
    uriArg?: string | Uri,
  ): Promise<void> {
    const target = resolveCommandTarget(uriArg);
    if (!target) return;
    const document = workspace.textDocuments.find(
      (candidate) => candidate.uri.toString() === target.toString(),
    );
    if (document?.isDirty) {
      showDiskBackedCommandWarning();
      return;
    }
    const existing = clientEntryForUri(target);
    if ((!existing || registry?.isUnused(existing)) && sharedTraceChannel) {
      await ensureClientForUri(target, sharedTraceChannel);
    }
    const entry = clientEntryForUri(target);
    if (!entry) {
      window.showWarningMessage(
        "ttsc language server is not running for this file.",
      );
      return;
    }
    try {
      await entry.ready;
    } catch {
      return; // The registry has reported the failed start.
    }
    try {
      const result = await entry.client.sendRequest(
        "workspace/executeCommand",
        {
          command,
          arguments: [target.toString()],
        },
      );
      if (!result || typeof result !== "object") {
        return;
      }
      const protoEdit = result as Parameters<
        typeof entry.client.protocol2CodeConverter.asWorkspaceEdit
      >[0];
      const edit =
        await entry.client.protocol2CodeConverter.asWorkspaceEdit(protoEdit);
      if (edit) {
        if (hasDirtyDocument(target, edit)) {
          showDiskBackedCommandWarning();
          return;
        }
        const applied = await workspace.applyEdit(edit);
        if (!applied) {
          window.showWarningMessage(
            `ttsc command ${command} could not apply the returned edits.`,
          );
        }
      }
    } catch (error) {
      window.showErrorMessage(`ttsc command ${command} failed: ${error}`);
    }
  }

  function hasDirtyDocument(target: Uri, edit?: WorkspaceEdit): boolean {
    const touched = new Set<string>([target.toString()]);
    for (const [uri] of edit?.entries() ?? []) {
      touched.add(uri.toString());
    }
    return workspace.textDocuments.some(
      (document) => document.isDirty && touched.has(document.uri.toString()),
    );
  }

  async function applyCommandWorkspaceEdit(
    command: string,
    result: unknown,
    args: readonly unknown[],
  ): Promise<void> {
    const changes = collectWorkspaceEditChanges(result);
    if (!changes) {
      return;
    }
    const dirty = dirtyDocumentURIs();
    if (
      commandArgumentsContainDirtyURI(args, dirty, canonicalDocumentURI) ||
      workspaceEditChangesTouchDirtyURI(changes, dirty, canonicalDocumentURI)
    ) {
      showDiskBackedCommandWarning();
      return;
    }
    const edit = workspaceEditFromChanges(changes);
    const applied = await workspace.applyEdit(edit);
    if (!applied) {
      window.showWarningMessage(
        `ttsc command ${command} could not apply the returned edits.`,
      );
    }
  }

  function workspaceEditFromChanges(changes: readonly NormalizedTextEdit[]) {
    const edit = new WorkspaceEdit();
    for (const textEdit of changes) {
      edit.replace(
        Uri.parse(textEdit.uri),
        new Range(
          textEdit.range.start.line,
          textEdit.range.start.character,
          textEdit.range.end.line,
          textEdit.range.end.character,
        ),
        textEdit.newText,
      );
    }
    return edit;
  }

  function commandArgumentsContainDirtyDocument(
    args: readonly unknown[],
  ): boolean {
    return commandArgumentsContainDirtyURI(
      args,
      dirtyDocumentURIs(),
      canonicalDocumentURI,
    );
  }

  /**
   * Spell a file URI the way the editor does, so a server's `file:///C:/x` and
   * the editor's `file:///c%3A/x` compare equal. Other strings stay unchanged.
   */
  function canonicalDocumentURI(value: string): string {
    if (!/^file:/i.test(value)) {
      return value;
    }
    try {
      return Uri.parse(value, true).toString();
    } catch {
      return value;
    }
  }

  function dirtyDocumentURIs(): Set<string> {
    return new Set(
      workspace.textDocuments
        .filter((document) => document.isDirty)
        .map((document) => document.uri.toString()),
    );
  }

  function showDiskBackedCommandWarning(): void {
    window.showWarningMessage(
      "ttsc plugin fixes and formatting use the saved project state. Save the file before running this command.",
    );
  }

  function resolveCommandTarget(uriArg?: string | Uri): Uri | undefined {
    if (uriArg instanceof Uri) {
      return uriArg;
    }
    if (typeof uriArg === "string") {
      return path.isAbsolute(uriArg) ? Uri.file(uriArg) : Uri.parse(uriArg);
    }
    return window.activeTextEditor?.document.uri;
  }

  function clientEntryForUri(uri: Uri): ClientEntry<C> | undefined {
    if (uri.scheme !== "file") return undefined;
    const root = selectDeepestRootForPath(uri.fsPath, clientRoots());
    return root ? registry?.find(root) : undefined;
  }

  async function ensureClientForUri(
    uri: Uri,
    traceChannel: LogOutputChannel,
  ): Promise<void> {
    await registry?.enqueue(async () => {
      const identities = createServerRootPathIdentityContext();
      const spec = resolveServerLaunchSpecForUri(
        uri,
        undefined,
        undefined,
        identities,
      );
      if (!spec) return;
      const existing = registry?.find(spec.cwd);
      if (existing && !registry?.isUnused(existing)) return;
      if (!existing) {
        await stopClientRoots(
          rootsToStopForTarget(
            clientRoots(),
            spec.cwd,
            process.platform,
            identities,
          ),
        );
      }
      await startClient(spec, traceChannel, true);
    });
  }

  /**
   * Open the clients that the documents need and let the others end. `retry`
   * follows an action of the user that can have repaired a project, so it reads
   * every project again and also starts servers that failed before.
   */
  async function reconcileClientsForDocuments(
    documents: readonly { languageId: string; uri: Uri }[],
    traceChannel: LogOutputChannel,
    fallbackSpecs: readonly ServerLaunchSpec[] = [],
    preferredUri?: Uri,
    retry: boolean = false,
    excludedRoots: readonly string[] = [],
  ): Promise<void> {
    const identities = createServerRootPathIdentityContext();
    const activeCandidate =
      preferredUri && preferredUri.scheme === "file"
        ? { languageId: "", uri: preferredUri }
        : window.activeTextEditor?.document;
    const active =
      activeCandidate &&
      (activeCandidate.uri.scheme !== "file" ||
        !excludedRoots.some((root) =>
          isPathInsideRoot(
            activeCandidate.uri.fsPath,
            root,
            process.platform,
            identities,
          ),
        ))
        ? activeCandidate
        : undefined;
    const activeUri =
      active && (active.languageId === "" || isSupportedDocument(active))
        ? active.uri
        : undefined;
    const orderedDocuments = documents
      .filter(isSupportedDocument)
      .filter((document) => document.uri.toString() !== activeUri?.toString())
      .sort((left, right) =>
        left.uri.fsPath < right.uri.fsPath
          ? -1
          : left.uri.fsPath > right.uri.fsPath
            ? 1
            : 0,
      );
    const specs = new Map<string, ServerLaunchSpec>();
    const pushSpec = (spec: ServerLaunchSpec | undefined) => {
      if (!spec) return;
      const key = rootKey(spec.cwd, process.platform, identities);
      if (!specs.has(key)) {
        specs.set(key, spec.id === key ? spec : { ...spec, id: key });
      }
    };
    const memo = new Map<string, ServerLaunchSpec | undefined>();
    const activeSpec = activeUri
      ? resolveServerLaunchSpecForUri(activeUri, memo, undefined, identities)
      : undefined;
    pushSpec(activeSpec);
    const stands =
      !retry &&
      [...memo].every(
        ([key, spec]) =>
          !discovered.has(key) || isSameLaunch(discovered.get(key), spec),
      );
    const known = stands ? discovered : undefined;
    for (const document of orderedDocuments) {
      pushSpec(
        resolveServerLaunchSpecForUri(document.uri, memo, known, identities),
      );
    }
    discovered = memo;
    for (const spec of fallbackSpecs) {
      pushSpec(spec);
    }
    const plannedRoots = planNonOverlappingClientRoots(
      [...specs.values()].map((spec) => spec.cwd),
      activeSpec?.cwd,
      process.platform,
      identities,
    );
    const unplanned = rootsToStopForPlan(
      clientRoots(),
      plannedRoots,
      process.platform,
      identities,
    );
    const conflicting = new Set(
      plannedRoots.flatMap((root) =>
        rootsToStopForTarget(unplanned, root, process.platform, identities),
      ),
    );
    await stopClientRoots([...conflicting]);
    for (const root of plannedRoots) {
      const spec = specs.get(rootKey(root, process.platform, identities));
      if (spec) {
        await startClient(spec, traceChannel, retry);
      }
    }
    // After the starts, which must still see which clients were unused.
    await registry?.idle(
      clientEntries(unplanned.filter((root) => !conflicting.has(root))),
    );
  }

  /**
   * Stop every client and start the ones that the open files need, then return
   * the entries that this restart opened.
   */
  async function restartClients(
    traceChannel: LogOutputChannel,
  ): Promise<ClientEntry<C>[]> {
    let opened: ClientEntry<C>[] = [];
    await registry?.enqueue(async () => {
      const active = window.activeTextEditor?.document;
      await stopClientRoots(clientRoots());
      await reconcileClientsForDocuments(
        workspace.textDocuments,
        traceChannel,
        resolveServerLaunchSpecs(),
        active && isSupportedDocument(active) ? active.uri : undefined,
        true,
      );
      opened = registry?.list() ?? [];
    });
    return opened;
  }

  function documentsOutsideRoots(
    documents: readonly { languageId: string; uri: Uri }[],
    roots: readonly string[],
  ): { languageId: string; uri: Uri }[] {
    if (roots.length === 0) {
      return [...documents];
    }
    const identities = createServerRootPathIdentityContext();
    return documents.filter(
      (document) =>
        document.uri.scheme !== "file" ||
        !roots.some((root) =>
          isPathInsideRoot(
            document.uri.fsPath,
            root,
            process.platform,
            identities,
          ),
        ),
    );
  }

  function clientRoots(): string[] {
    return registry?.list().map((entry) => entry.root) ?? [];
  }

  async function stopClientRoots(roots: readonly string[]): Promise<void> {
    await registry?.stop(clientEntries(roots));
  }

  function clientEntries(roots: readonly string[]): ClientEntry<C>[] {
    return roots.flatMap((root) => {
      const entry = registry?.find(root);
      return entry ? [entry] : [];
    });
  }

  function isSupportedDocument(document: {
    languageId: string;
    uri: Uri;
  }): boolean {
    return (
      document.uri.scheme === "file" &&
      SUPPORTED_LANGUAGE_IDS.has(document.languageId)
    );
  }

  async function startClient(
    spec: ServerLaunchSpec,
    traceChannel: LogOutputChannel,
    retry: boolean,
  ): Promise<void> {
    await registry?.open({
      id: spec.id,
      // The config is an argument of the server. Its directory is the root, so
      // the name tells one from another under every spelling of the path.
      launcher: [
        spec.launcher,
        spec.version,
        path.basename(spec.candidate.tsconfig ?? ""),
      ].join("\0"),
      root: spec.cwd,
      retry,
      create: () => {
        const watcher = workspace.createFileSystemWatcher(
          new RelativePattern(spec.cwd, "**/{tsconfig,jsconfig}*.json"),
        );
        try {
          const client = props.createClient(
            spec.name,
            createServerOptions(spec.launcher, spec.candidate),
            buildClientOptions(traceChannel, spec, watcher),
          );
          client.onNotification(METHOD_PLUGIN_SELECTION_CHANGED, () => {
            client.expectPluginSelectionRestart();
          });
          return { client, release: () => watcher.dispose() };
        } catch (error) {
          watcher.dispose();
          throw error;
        }
      },
    });
  }

  async function activate(context: vscode.ExtensionContext): Promise<void> {
    registry = new ClientRegistry({
      idleLimit: IDLE_LIMIT,
      idleTimeout: IDLE_TIMEOUT,
      schedule: props.schedule ?? scheduleTimeout,
      onStartFailure: (root, error) =>
        void window.showErrorMessage(
          `ttsc: the language server for ${root} did not start: ${error}. See the ttsc output, then run "ttsc: Restart language server".`,
        ),
      onStopFailure: (root, error) =>
        sharedTraceChannel?.appendLine(
          `ttsc: failed to stop the language server for ${root}: ${error}`,
        ),
      onTaskFailure: (error) =>
        void window.showErrorMessage(
          `ttsc: language server planning failed: ${error}`,
        ),
      stopTimeout: STOP_TIMEOUT,
    });
    const specs = resolveServerLaunchSpecs();
    if (specs.length === 0) {
      window.showErrorMessage(
        "ttsc: could not resolve ttscserver from the active file or any workspace folder. Set ttsc.serverPath to an absolute path.",
      );
    }

    const traceChannel = window.createOutputChannel("ttsc (trace)", {
      log: true,
    });
    sharedTraceChannel = traceChannel;
    context.subscriptions.push(traceChannel);

    context.subscriptions.push(
      commands.registerCommand("ttsc.lint.fixAll", (uri?: string | Uri) =>
        executeServerCommand("ttsc.lint.fixAll", uri),
      ),
      commands.registerCommand("ttsc.format.document", (uri?: string | Uri) =>
        executeServerCommand("ttsc.format.document", uri),
      ),
      commands.registerCommand("ttsc.server.restart", async () => {
        const opened = await restartClients(traceChannel);
        if (opened.length === 0) {
          window.showWarningMessage(
            "ttsc: language server is not running for any open file.",
          );
          return;
        }
        // Outside the queue: a server that never becomes ready leaves this
        // command waiting, and the next restart can still replace it.
        await Promise.allSettled(opened.map((entry) => entry.ready));
        const current = registry?.list() ?? [];
        if (opened.some((entry) => current.includes(entry))) {
          window.showInformationMessage("ttsc: language server restarted.");
        }
      }),
      workspace.onDidOpenTextDocument((document) => {
        if (!isSupportedDocument(document)) return;
        void registry?.enqueue(() =>
          reconcileClientsForDocuments(
            workspace.textDocuments,
            traceChannel,
            [],
            document.uri,
          ),
        );
      }),
      workspace.onDidCloseTextDocument((document) => {
        if (!isSupportedDocument(document)) return;
        void registry?.enqueue(() =>
          reconcileClientsForDocuments(workspace.textDocuments, traceChannel),
        );
      }),
      window.onDidChangeActiveTextEditor((editor) => {
        const document = editor?.document;
        void registry?.enqueue(() =>
          reconcileClientsForDocuments(
            workspace.textDocuments,
            traceChannel,
            [],
            document && isSupportedDocument(document)
              ? document.uri
              : undefined,
          ),
        );
      }),
      workspace.onDidChangeWorkspaceFolders((event) => {
        void registry?.enqueue(async () => {
          const removedFolders = event.removed
            .filter((folder) => folder.uri.scheme === "file")
            .map((folder) => folder.uri.fsPath);
          const identities = createServerRootPathIdentityContext();
          const currentRoots = clientRoots();
          const removedRoots: string[] = [];
          for (const folder of event.removed) {
            if (folder.uri.scheme !== "file") continue;
            for (const root of rootsInsideRemovedWorkspace(
              currentRoots,
              folder.uri.fsPath,
              process.platform,
              identities,
            )) {
              removedRoots.push(root);
            }
          }
          await stopClientRoots(removedRoots);
          const addedRoots = event.added
            .filter((folder) => folder.uri.scheme === "file")
            .map((folder) => folder.uri.fsPath);
          const addedSpecs = createServerLaunchSpecs(
            createResolutionCandidates(
              { workspaceRoots: addedRoots },
              identities,
            ),
            identities,
          );
          await reconcileClientsForDocuments(
            documentsOutsideRoots(workspace.textDocuments, removedFolders),
            traceChannel,
            addedSpecs,
            undefined,
            true,
            removedFolders,
          );
        });
      }),
      workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration("ttsc.serverPath")) {
          return;
        }
        warnedRelativeServerPaths.clear();
        void restartClients(traceChannel);
      }),
    );

    await registry.enqueue(() =>
      reconcileClientsForDocuments(
        workspace.textDocuments,
        traceChannel,
        specs,
      ),
    );
  }

  async function deactivate(): Promise<void> {
    try {
      await registry?.close();
    } finally {
      registry = undefined;
      sharedTraceChannel = undefined;
      warnedRelativeServerPaths.clear();
      discovered = new Map();
    }
  }

  return { activate, deactivate };
}

function isSameLaunch(
  left: ServerLaunchSpec | undefined,
  right: ServerLaunchSpec | undefined,
): boolean {
  return (
    left?.id === right?.id &&
    left?.launcher === right?.launcher &&
    left?.version === right?.version &&
    left?.candidate.tsconfig === right?.candidate.tsconfig
  );
}

function scheduleTimeout(task: () => void, delay: number): () => void {
  const timer = setTimeout(task, delay);
  return () => clearTimeout(timer);
}

const SUPPORTED_LANGUAGE_IDS = new Set([
  "typescript",
  "typescriptreact",
  "javascript",
  "javascriptreact",
]);
