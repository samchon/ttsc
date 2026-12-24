/**
 * The part of Monaco's TypeScript defaults that registers declaration text.
 *
 * @evidence contracts/common.md#principled-implementation Monaco's own registration signature, whose disposable ends the registration.
 * @evidence contracts/common.md#clear-and-simple-design Naming only the used member keeps the registry independent of the editor package.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The interface is satisfied by Monaco's documented defaults, not by an internal service.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies the object that a caller passes.
 */
export interface IEditorLibTarget {
  /**
   * Register one declaration file and return its disposer.
   *
   * @evidence contracts/common.md#principled-implementation Content and virtual path identify one registration.
   * @evidence contracts/common.md#clear-and-simple-design Ending a registration needs only the returned disposer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Removal goes through the disposer rather than editor storage.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the result's purpose.
   */
  addExtraLib(content: string, file: string): { dispose(): void };
}

/**
 * Keep an editor's declaration files equal to the latest map.
 *
 * The map and the editor arrive in either order: package declarations can load
 * before Monaco does, and `@monaco-editor/react` calls only the `onMount` of
 * the first render. The registry therefore holds the latest map itself and
 * installs it when the editor attaches.
 *
 * @evidence contracts/common.md#principled-implementation The latest map and the attached target are both state, so whichever arrives second completes the installation.
 * @evidence contracts/common.md#clear-and-simple-design The class owns registration only; React keeps the map and Monaco keeps the declarations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Arrival order is modeled instead of retried or delayed.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains why neither side can be assumed first.
 */
export class EditorExtraLibs {
  private target: IEditorLibTarget | null = null;
  private libs: Readonly<Record<string, string>> = {};
  private readonly registered = new Map<
    string,
    { content: string; dispose(): void }
  >();

  /**
   * Install the latest map into the editor that has just mounted.
   *
   * @evidence contracts/common.md#principled-implementation Registrations of a previous target end before the new one receives the whole map.
   * @evidence contracts/common.md#clear-and-simple-design Attaching reuses the same synchronization as a map change.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The current map is installed, not the one the first render captured.
   * @evidence contracts/common.md#meaningful-documentation Native prose states when to call it.
   */
  public attach(target: IEditorLibTarget): void {
    if (this.target !== target) this.release();
    this.target = target;
    this.synchronize();
  }

  /**
   * Make this map the installed one, now or when an editor attaches.
   *
   * Only files that were added, changed or removed are touched, so a new
   * package does not register every other declaration again.
   *
   * @evidence contracts/common.md#principled-implementation Path and content decide whether a registration is still valid.
   * @evidence contracts/common.md#clear-and-simple-design Callers pass the whole map and never compute a difference.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unchanged content is compared, not assumed from the map's identity or size.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the deferred case and which files are touched.
   */
  public replace(libs: Readonly<Record<string, string>>): void {
    this.libs = libs;
    this.synchronize();
  }

  /**
   * End every registration and forget the map.
   *
   * The editor stays attached, so a later `replace` installs again. React's
   * development double mount relies on that.
   *
   * @evidence contracts/common.md#principled-implementation Monaco's defaults are shared by every editor on the page, so an unmounted editor must take its declarations with it.
   * @evidence contracts/common.md#clear-and-simple-design Disposal clears owned state and leaves reattachment to the next replace.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Forgetting the map keeps a late mount from installing declarations of a closed editor.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains why the target is kept.
   */
  public dispose(): void {
    this.libs = {};
    this.release();
  }

  private synchronize(): void {
    if (this.target === null) return;
    for (const [file, lib] of this.registered)
      if (this.libs[file] !== lib.content) {
        lib.dispose();
        this.registered.delete(file);
      }
    for (const [file, content] of Object.entries(this.libs))
      if (!this.registered.has(file)) {
        const disposable = this.target.addExtraLib(content, file);
        this.registered.set(file, {
          content,
          dispose: () => disposable.dispose(),
        });
      }
  }

  private release(): void {
    for (const lib of this.registered.values()) lib.dispose();
    this.registered.clear();
  }
}
