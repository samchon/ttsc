import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";
import { ProcessIdentity } from "ttsc/internal/process";

import { TtscSharedPayloadError } from "../errors/TtscSharedPayloadError";

/**
 * The content-addressed module texts and source maps of a shared compile store
 * (samchon/ttsc#2143, samchon/ttsc#2313).
 *
 * A payload is immutable under the sha256 of its content, so its name answers
 * whether a publication must write it. One directory listing therefore replaces
 * a question per module. A payload is read only when its module is delivered.
 *
 * A prune and a publication run in different processes without a common lock.
 * The publisher writes its manifest first and lists the payloads afterwards.
 * The prune moves payloads aside first and lists the manifests afterwards. One
 * of the two sees the other, so the publisher writes a moved payload again or
 * the prune puts it back. A failed return leaves a complete file for the next
 * prune. An admitted reader can still verify a moved file by its content key
 * during that interval.
 *
 * @evidence contracts/common.md#principled-implementation Opposite write-then-list orders make a concurrent publication or removal visible to at least one side without comparing file times.
 * @evidence contracts/common.md#clear-and-simple-design One owner writes, restores, reads and retires payloads; manifests, locks and budgets stay with the claim.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every payload is verified against its key when it is read, and an altered one is removed and refused.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs explain the key, the lazy read and the order that keeps a named payload.
 * @evidence contracts/portability.md#os-neutral-implementation Names are lowercase hex on every filesystem; a refused Windows replacement is accepted only when the stored bytes match the key.
 * @evidence contracts/performance.md#efficient-algorithms Filesystem operations follow the payloads that change, plus one listing per question.
 * @evidence contracts/performance.md#reuse-equivalent-work Stored payloads are neither written, touched nor read by a later publication.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Adopted results hold content keys instead of texts; memoized keys are held weakly by their readers.
 */
export namespace SharedCompilePayloads {
  /**
   * Asynchronous filesystem operations; a test can count or order them.
   *
   * @evidence contracts/common.md#principled-implementation The type is Node's own, so the default and a supplied view follow the same rules.
   * @evidence contracts/common.md#clear-and-simple-design One alias names the seam.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A caller supplies its operations instead of replacing Node's.
   * @evidence contracts/common.md#meaningful-documentation The summary states why the operations are a parameter.
   * @evidence contracts/portability.md#os-neutral-implementation Native semantics stay with Node's operations.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type performs no work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type performs no work to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type owns no state.
   */
  export type IO = typeof fs.promises;

  /** Directory of the payloads inside a store. */
  const DIRECTORY = "payloads";

  const CONTENT_KEY = /^[0-9a-f]{64}$/;

  /** The extra component distinguishes complete payloads from partial writes. */
  const RETIRED =
    /^([0-9a-f]{64})\.retired\.[^.]+\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;

  /** Content key of each lazy read whose text was already hashed. */
  const KEYS = new WeakMap<object, string>();

  /** The lazy reads {@link lazy} installed. */
  const READERS = new WeakSet<object>();

  /**
   * Whether `value` is spelled as a content key.
   *
   * @evidence contracts/common.md#principled-implementation The key grammar is a lowercase sha256.
   * @evidence contracts/common.md#clear-and-simple-design One expression owns the grammar.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Anything else, a relative path among it, is refused.
   * @evidence contracts/common.md#meaningful-documentation The summary states the question.
   * @evidence contracts/portability.md#os-neutral-implementation The grammar has no case variant or separator.
   * @evidence contracts/performance.md#efficient-algorithms Bounded by the key length.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant check has nothing to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function isKey(value: unknown): value is string {
    return typeof value === "string" && CONTENT_KEY.test(value);
  }

  /**
   * The native path of the payload `key` names in `store`.
   *
   * @evidence contracts/common.md#principled-implementation Every operation addresses a payload through this one rule.
   * @evidence contracts/common.md#clear-and-simple-design One join.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Callers pass keys that {@link isKey} accepted.
   * @evidence contracts/common.md#meaningful-documentation The summary states the answer.
   * @evidence contracts/portability.md#os-neutral-implementation Node joins the native path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Constant work.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is worth reusing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function locate(store: string, key: string): string {
    return path.join(store, DIRECTORY, key);
  }

  /**
   * The keys of the payloads `store` holds now. A store without the directory
   * holds none.
   *
   * @evidence contracts/common.md#principled-implementation The directory is the shared inventory of independent processes.
   * @evidence contracts/common.md#clear-and-simple-design One listing, filtered by the key grammar.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Partial writes are not reported as payloads.
   * @evidence contracts/common.md#meaningful-documentation The summary states the absent case.
   * @evidence contracts/portability.md#os-neutral-implementation Listed names are compared as exact lowercase keys.
   * @evidence contracts/performance.md#efficient-algorithms One operation answers for every payload.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Another process can change the directory, so each question lists it.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The set belongs to the caller.
   */
  export async function list(store: string, io: IO): Promise<Set<string>> {
    const names = await io
      .readdir(path.join(store, DIRECTORY))
      .catch(() => [] as string[]);
    return new Set(names.filter(isKey));
  }

  /**
   * Store the module texts and source maps of `result` that `store` lacks.
   *
   * @returns The result's sections as content keys, and `confirm`, which the
   *   publisher calls after its manifest is in place to write again whatever a
   *   concurrent prune moved aside meanwhile.
   * @evidence contracts/common.md#principled-implementation The key is the hash of the exact stored bytes, and confirmation follows the manifest rename.
   * @evidence contracts/common.md#clear-and-simple-design One helper maps a section and one closure confirms it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A stored payload is trusted by name here only because each reader verifies it.
   * @evidence contracts/common.md#meaningful-documentation The result documents when the caller confirms.
   * @evidence contracts/portability.md#os-neutral-implementation Files are renamed into place through native paths.
   * @evidence contracts/performance.md#efficient-algorithms Two listings, and one write per payload the store lacks. A text is hashed unless an earlier publication hashed the same lazy read.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged modules carried from an earlier result keep their memoized key without being read from the output spill.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One text is in hand at a time; confirmation refers to the result instead of copying texts.
   */
  export async function write(
    store: string,
    result: Exclude<
      ITtscCompilerTransformation,
      ITtscCompilerTransformation.IException
    >,
    io: IO,
  ): Promise<{
    typescript: Record<string, string>;
    sourceMaps?: Record<string, string>;
    confirm: () => Promise<void>;
  }> {
    await io.mkdir(path.join(store, DIRECTORY), { recursive: true });
    const stored = await list(store, io);
    const texts = new Map<string, () => string>();
    const section = async <T>(
      record: Readonly<Record<string, T>>,
      encode: (value: T) => string,
    ): Promise<Record<string, string>> => {
      const keys: [string, string][] = [];
      for (const file of Object.keys(record)) {
        const read = () => encode(record[file]!);
        const get = Object.getOwnPropertyDescriptor(record, file)?.get;
        let key = get === undefined ? undefined : KEYS.get(get);
        let text: string | undefined;
        if (key === undefined) {
          text = read();
          key = digest(text);
          if (get !== undefined) KEYS.set(get, key);
        }
        texts.set(key, read);
        if (!stored.has(key)) {
          await put(store, key, text ?? read(), io);
          stored.add(key);
        }
        keys.push([file, key]);
      }
      return Object.fromEntries(keys);
    };
    const typescript = await section(result.typescript, (text) => text);
    const sourceMaps =
      result.sourceMaps === undefined
        ? undefined
        : await section(result.sourceMaps, (map) => JSON.stringify(map));
    return {
      typescript,
      ...(sourceMaps === undefined ? {} : { sourceMaps }),
      confirm: async () => {
        const present = await list(store, io);
        for (const [key, read] of texts)
          if (!present.has(key)) await put(store, key, read(), io);
      },
    };
  }

  /**
   * A record whose entries read and verify their payload each time they are
   * used. A prune can move a file between adoption and delivery. Until it puts
   * the file back, the complete saved copy can answer the same read.
   *
   * @param keys Content key of each entry.
   * @param decode Turns the verified text into the entry, or throws.
   * @param refuse Called before the error when a payload is missing, altered or
   *   undecodable, so its publication is not adopted again.
   * @evidence contracts/common.md#principled-implementation Verification happens on the bytes a delivery uses, so a payload altered after adoption is still refused.
   * @evidence contracts/common.md#clear-and-simple-design One getter per entry closes over its path and key.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read throws its own error type and never yields an empty module.
   * @evidence contracts/common.md#meaningful-documentation The parameters state decoding and refusal.
   * @evidence contracts/portability.md#os-neutral-implementation Entries are defined as own properties, so no file name can reach a prototype.
   * @evidence contracts/performance.md#efficient-algorithms Building the record reads nothing. Only a missing name costs a directory listing, verification of complete candidates for that key and, if none match, one check for a concurrent return.
   * @evidence contracts/performance.md#reuse-equivalent-work The verified key is memoized for the reader.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The record retains paths and keys and holds no descriptor. A missing name uses one transient listing and one saved payload at a time.
   */
  export function lazy<T>(
    store: string,
    keys: Readonly<Record<string, string>>,
    decode: (text: string) => T,
    refuse: () => void,
  ): Record<string, T> {
    const record: Record<string, T> = {};
    for (const [name, key] of Object.entries(keys)) {
      const file = locate(store, key);
      const get = (): T => {
        try {
          return decode(read(file, key).toString("utf8"));
        } catch (error) {
          refuse();
          throw new TtscSharedPayloadError(file, error);
        }
      };
      KEYS.set(get, key);
      READERS.add(get);
      Object.defineProperty(record, name, {
        configurable: true,
        enumerable: true,
        get,
      });
    }
    return record;
  }

  /** Read a verified payload without taking ownership from a concurrent prune. */
  function read(file: string, key: string): Buffer {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // An adoption after the first marker listing can finish before the
      // rename. The second listing will protect its keys, but delivery can
      // already be reading them (#3353). Ignore writers' partial files.
      const directory = path.dirname(file);
      for (const entry of fs.readdirSync(directory)) {
        if (!entry.startsWith(key) || !RETIRED.test(entry)) continue;
        const saved = path.join(directory, entry);
        try {
          if (!fs.lstatSync(saved).isFile()) continue;
          const copy = fs.readFileSync(saved);
          if (digest(copy) === key) return copy;
        } catch {
          // A different prune may have already returned or removed this copy.
        }
      }
      // Restoration can finish before the listing or while we read a copy.
      bytes = fs.readFileSync(file);
    }
    if (digest(bytes) !== key) {
      // A publication keeps a stored payload unread. Removing this one
      // lets the next publication write it again.
      fs.rmSync(file, { force: true });
      throw new Error("the content does not match its key");
    }
    return bytes;
  }

  /**
   * Whether the entry `name` of `record` reads from a shared store, which
   * already keeps it on disk.
   *
   * @evidence contracts/common.md#principled-implementation Only a reader installed by this owner answers true.
   * @evidence contracts/common.md#clear-and-simple-design One descriptor lookup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The payload is not read to answer.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the answer means for a caller.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is involved.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Constant work.
   * @evidence contracts/performance.md#reuse-equivalent-work The output spill skips entries that are already stored.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function owns(record: object, name: string): boolean {
    const get = Object.getOwnPropertyDescriptor(record, name)?.get;
    return get !== undefined && READERS.has(get);
  }

  /**
   * Remove the payloads outside `kept`, and the partial writes of processes
   * that are gone.
   *
   * Payloads are first renamed aside. `named` then lists the manifests again,
   * and a payload that a manifest published meanwhile names goes back. A
   * complete file left aside by an earlier prune gets the same decision.
   *
   * @param kept Keys the surviving manifests name.
   * @param named Keys every manifest names at the time of the call.
   * @param gone Whether the named owner of a partial write has ended.
   * @evidence contracts/common.md#principled-implementation The second manifest listing follows every rename, so it sees each publication whose confirmation could have missed the rename.
   * @evidence contracts/common.md#clear-and-simple-design One pass moves candidates and one pass settles them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed listing requests every return. A competing copy must match its key before the saved file is discarded.
   * @evidence contracts/common.md#meaningful-documentation The order and each parameter are documented.
   * @evidence contracts/portability.md#os-neutral-implementation A hard link restores the name without replacing a writer. A missing target permits a native rename on filesystems without links.
   * @evidence contracts/performance.md#efficient-algorithms One directory scan. Only moved files need a fresh manifest listing. Hash saved bytes on retry or before replacing a file and competing bytes after a refused link.
   * @evidence contracts/performance.md#reuse-equivalent-work Kept payloads are recognized by name. A restored link shares the saved bytes.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One path pair per moved file and one competing payload at a time. A later prune retries failed returns and removals. Persistent refusals can exceed the disk budget.
   */
  export async function retire(
    store: string,
    kept: ReadonlySet<string>,
    named: () => Promise<ReadonlySet<string>>,
    gone: (owner: string, left: string) => boolean,
    io: IO,
  ): Promise<void> {
    const directory = path.join(store, DIRECTORY);
    const moved: { key: string; aside: string; retry: boolean }[] = [];
    for (const entry of await io.readdir(directory).catch(() => [])) {
      const file = path.join(directory, entry);
      if (entry.endsWith(".tmp")) {
        // A moved payload is complete, even if the prune stopped before
        // checking the manifests. Never recover a writer's partial file (#3284).
        const key = RETIRED.exec(entry)?.[1];
        if (key !== undefined) moved.push({ key, aside: file, retry: true });
        else if (gone(entry.split(".").at(-3) ?? "", file))
          await io.rm(file, { force: true }).catch(() => undefined);
      } else if (!kept.has(entry)) {
        const aside = temporary(`${file}.retired`);
        // Older pruners in another process table judge all temporary files
        // by age. A rename keeps the age the payload already had (#2521).
        const now = new Date();
        await io.utimes(file, now, now).catch(() => undefined);
        await io.rename(file, aside).then(
          () => moved.push({ key: entry, aside, retry: false }),
          () => undefined,
        );
      }
    }
    if (moved.length === 0) return;
    const current = await named().catch(() => undefined);
    for (const { key, aside, retry } of moved) {
      if (current === undefined || current.has(key)) {
        const target = locate(store, key);
        try {
          // Discard a corrupt leftover. Leave unreadable copies for later.
          if (!retry || (await matches(aside, key, io))) {
            if (!(await restore(aside, target, key, retry, io))) continue;
          }
        } catch {
          continue;
        }
      }
      await io.rm(aside, { force: true }).catch(() => undefined);
    }
  }

  /** Whether the caller can remove the saved name after this return. */
  async function restore(
    aside: string,
    target: string,
    key: string,
    verified: boolean,
    io: IO,
  ): Promise<boolean> {
    try {
      await io.link(aside, target);
      return true;
    } catch {
      // A refusal alone says nothing about a concurrent writer's bytes.
      try {
        return await matches(target, key, io);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    // A writer can arrive between the missing target and the rename.
    // Replace it only with bytes for the same key.
    if (verified || (await matches(aside, key, io)))
      await io.rename(aside, target);
    return false;
  }

  async function matches(file: string, key: string, io: IO): Promise<boolean> {
    return (
      (await io.lstat(file)).isFile() && digest(await io.readFile(file)) === key
    );
  }

  function digest(content: string | Buffer): string {
    return crypto.createHash("sha256").update(content).digest("hex");
  }

  /** `<file>.<owner>.<uuid>.tmp`, which names its writer for reclamation. */
  function temporary(file: string): string {
    return `${file}.${ProcessIdentity.name()}.${crypto.randomUUID()}.tmp`;
  }

  async function put(
    store: string,
    key: string,
    text: string,
    io: IO,
  ): Promise<void> {
    const target = locate(store, key);
    const partial = temporary(target);
    try {
      await io.writeFile(partial, text, "utf8");
      await io.rename(partial, target).catch(async (error) => {
        // Windows refuses to replace a payload another worker holds open; the
        // payload it holds is trusted only when it matches its key.
        const bytes = await io.readFile(target).catch(() => undefined);
        if (bytes === undefined || digest(bytes) !== key) throw error;
      });
    } finally {
      await io.rm(partial, { force: true }).catch(() => undefined);
    }
  }
}
