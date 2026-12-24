import type { OpenApi } from "@typia/interface";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

import type { ILocalSource } from "./ILocalSource";
import { canonicalDigest } from "./canonicalDigest";
import { normalizeSwaggerDocument } from "./normalizeSwaggerDocument";
import { withSwaggerPathItems } from "./withSwaggerPathItems";

const MAX_DOCUMENT_BYTES: number = 16 * 1024 * 1024;
const REMOTE_TIMEOUT_MILLISECONDS: number = 30_000;
const UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });
const METHODS = [
  "get",
  "post",
  "put",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
  "query",
] as const satisfies readonly OpenApi.Method[];

interface ISwaggerDocumentInventory {
  source: string;
  operations: ISwaggerOperation[];
  digest: string;
  references?: ISwaggerReference[];
}

interface ISwaggerDocumentProblem {
  source: string;
  message: string;
  digest: string;
  references?: ISwaggerReference[];
}

/**
 * A document that an outcome read by its name: a native path, or a URL. The
 * document itself is one when it refers to its own file by name.
 *
 * The digest is that of its raw bytes, and empty for a URL and for a file that
 * could not be read.
 */
interface ISwaggerReference {
  location: string;
  digest: string;
}

/** One document of a request, parsed when its first reader asks. */
interface IOpenedDocument {
  digest: string;
  parse: () => unknown;
}

type INormalizedDocument = ReturnType<typeof normalizeSwaggerDocument>;

interface ISwaggerOperation {
  method: string;
  path: string;

  /**
   * The operation's content and effective server/authentication contract.
   *
   * The native side receives identities and cannot recompute this: it never
   * sees the normalized document. Nothing inside an OpenAPI operation hosts an
   * evidence tag, so nothing is excluded, and the operation is the unit, so
   * there is no subtree to compose.
   */
  digest: string;
}

/**
 * One source read, with the identity of the bytes it came from.
 *
 * The digest is empty for a remote source. A URL has nothing the native side
 * can hash without fetching it again, so it never participates in the local
 * content-addressed cache. The native host separately retains successful URL
 * results for its process lifetime; a new process fetches the URL again.
 */
interface IReadSource {
  text: string;
  digest: string;
}

/** What reads a remote document: the request, and the signal that ends it. */
interface ISwaggerTransport {
  fetch: (source: string, init: { signal: AbortSignal }) => Promise<Response>;
  deadline: (milliseconds: number) => AbortSignal;
}

const NATIVE_TRANSPORT: ISwaggerTransport = {
  fetch: (source, init) => fetch(source, init),
  deadline: (milliseconds) => AbortSignal.timeout(milliseconds),
};

/**
 * Loads and normalizes every configured Swagger source for the native rule.
 *
 * The native contributor is Go, while the version converter is JavaScript. This
 * function is the narrow process boundary between them: it accepts only source
 * locations and returns operation identities, each carrying a digest of the
 * operation's content taken here because this is the only side that sees the
 * document, including inherited servers and authentication. Equivalent explicit
 * overrides and security-set ordering keep that contract's digest stable.
 *
 * URL protocols are interpreted by the URL parser, preserving the configured
 * source spelling in every returned inventory or problem. Local paths resolve
 * against the supplied root and carry their raw-byte digest; remote sources
 * carry no content-cache digest and retain normal fetch and TLS failures.
 *
 * Native configuration owns locator validation. The URL parser canonicalizes
 * protocol case without changing document paths or replacing fetch and its TLS
 * validation. Local paths retain path.resolve and raw-byte SHA256 identity;
 * normalization and operation digests remain independent of source spelling.
 *
 * One source reader separates URL transport from local byte reading. The outer
 * per-source boundary preserves original identity and collects every read or
 * normalization problem. Remote content has no local cache digest. The matching
 * configuration guide states scheme case and unsupported file URLs. Local reads
 * use one handle, acquire at most 16MiB of input plus a sentinel byte, and fill
 * bounded chunks across short reads. Every acquired-handle path awaits a close
 * attempt. A rejected close becomes a source problem with no read digest and
 * may replace an earlier read error; it does not certify successful resource
 * release. UTF-8 decoding and parsing have their own costs; this byte limit is
 * not a total process-memory quota.
 *
 * @internal
 */
export const loadSwaggerOperations = async (
  request: {
    root: string;
    sources: string[];
  },
  transport: ISwaggerTransport = NATIVE_TRANSPORT,
  open: (location: string, flags: "r") => Promise<ILocalSource> = fs.open,
) => {
  // One request reads and parses each document once, whether a source names it
  // or any number of path items do.
  const opened = new Map<string, Promise<IOpenedDocument>>();
  const openDocument = (
    location: string,
    spelling: string,
  ): Promise<IOpenedDocument> => {
    let document = opened.get(location);
    if (document === undefined) {
      document = readSource(request.root, spelling, transport, open).then(
        openedDocument,
      );
      opened.set(location, document);
    }
    return document;
  };
  const loaded: Array<ISwaggerDocumentInventory | ISwaggerDocumentProblem> =
    await Promise.all(
      request.sources.map(async (source) => {
        let digest: string = "";
        const references = new Map<string, string>();
        try {
          const location: string = source.includes("://")
            ? new URL(source).href
            : pathToFileURL(path.resolve(request.root, source)).href;
          const document = await openDocument(location, source);
          digest = document.digest;
          let settled = true;
          const parts = await withSwaggerPathItems(
            { location, document: document.parse() },
            async (referred) => {
              const spelling: string = referred.startsWith("file:")
                ? fileURLToPath(referred)
                : referred;
              // Named before it is read: a file that is missing now ends this
              // outcome when it appears.
              references.set(spelling, "");
              try {
                const other = await openDocument(referred, spelling);
                references.set(spelling, other.digest);
                return other.parse();
              } catch (error) {
                if (spelling === referred) settled = false;
                throw error;
              }
            },
            valueAt,
          ).catch((error: unknown) => {
            // An address that failed can answer the next time, and no local
            // byte would tell. Without a digest the failure is not remembered.
            if (!settled) digest = "";
            throw error;
          });
          return {
            source,
            operations: operationsOf(
              parts.map((part) => normalizeSwaggerDocument(part, componentAt)),
            ),
            digest,
            ...referencesOf(references),
          } satisfies ISwaggerDocumentInventory;
        } catch (error) {
          return {
            source,
            message: source.includes("://")
              ? redactSwaggerUrls(errorMessage(error), source)
              : errorMessage(error),
            digest,
            ...referencesOf(references),
          } satisfies ISwaggerDocumentProblem;
        }
      }),
    );
  return {
    documents: loaded.filter(isInventory),
    problems: loaded.filter(isProblem),
  };
};

const openedDocument = ({ text, digest }: IReadSource): IOpenedDocument => {
  let parsed: { value: unknown } | undefined;
  return {
    digest,
    parse: () => (parsed ??= { value: parse(text) as unknown }).value,
  };
};

const referencesOf = (
  references: Map<string, string>,
): { references?: ISwaggerReference[] } =>
  references.size === 0
    ? {}
    : {
        references: [...references]
          .sort(([left], [right]) => (left < right ? -1 : 1))
          .map(([location, digest]) => ({ location, digest })),
      };

const readSource = async (
  root: string,
  source: string,
  transport: ISwaggerTransport,
  open: (location: string, flags: "r") => Promise<ILocalSource>,
): Promise<IReadSource> => {
  if (source.includes("://")) {
    const location: URL = new URL(source);
    if (location.protocol !== "http:" && location.protocol !== "https:")
      throw new Error("only http: and https: URLs are supported");
    return { text: await readRemoteSource(source, transport), digest: "" };
  }

  // A local document may sit anywhere on the filesystem, including above the
  // project or on an absolute path. The native decoder is what validates the
  // spelling; this side only has to resolve it the same way, which
  // `path.resolve` already does for both forms.
  const location: string = path.resolve(root, source);
  const handle = await open(location, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile())
      throw new Error("the local Swagger source is not a file");
    if (stat.size > MAX_DOCUMENT_BYTES) throw documentSizeError();
    // The file can grow after stat. Read at most the limit plus one sentinel
    // byte from this same handle, rather than allocating its new whole size.
    const chunks: Buffer[] = [];
    let length = 0;
    let chunk = Buffer.allocUnsafe(64 * 1024);
    let used = 0;
    while (true) {
      const { bytesRead } = await handle.read(
        chunk,
        used,
        Math.min(chunk.length - used, MAX_DOCUMENT_BYTES - length + 1),
        null,
      );
      if (bytesRead === 0) {
        if (used > 0) chunks.push(chunk.subarray(0, used));
        break;
      }
      length += bytesRead;
      if (length > MAX_DOCUMENT_BYTES) throw documentSizeError();
      used += bytesRead;
      // Short reads fill the same buffer. Retaining a new 64KiB backing
      // allocation for every one-byte read would defeat the memory bound.
      if (used === chunk.length) {
        chunks.push(chunk);
        chunk = Buffer.allocUnsafe(
          Math.min(64 * 1024, MAX_DOCUMENT_BYTES - length + 1),
        );
        used = 0;
      }
    }
    const content = Buffer.concat(chunks, length);
    // Cache identity hashes exactly the accepted raw bytes. Invalid UTF-8 is
    // an unreadable source and returns no read result or content-cache digest.
    return {
      text: decodeUtf8(content),
      digest: createHash("sha256").update(content).digest("hex"),
    };
  } finally {
    await handle.close();
  }
};

const documentSizeError = (): Error =>
  new Error(
    `the Swagger document exceeds the ${MAX_DOCUMENT_BYTES} byte limit`,
  );

const readRemoteSource = async (
  source: string,
  transport: ISwaggerTransport,
): Promise<string> => {
  const response: Response = await transport.fetch(source, {
    signal: transport.deadline(REMOTE_TIMEOUT_MILLISECONDS),
  });
  if (!response.ok) {
    // An unread body holds the connection, and the connection the process.
    await response.body?.cancel();
    throw new Error(
      `HTTP ${response.status} ${response.statusText || "response"}`,
    );
  }
  if (response.body === null) return "";

  const reader: ReadableStreamDefaultReader<Uint8Array> =
    response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length: number = 0;
  while (true) {
    const next: ReadableStreamReadResult<Uint8Array> = await reader.read();
    if (next.done) break;
    length += next.value.byteLength;
    if (length > MAX_DOCUMENT_BYTES) {
      await reader.cancel();
      throw new Error(
        `the Swagger document exceeds the ${MAX_DOCUMENT_BYTES} byte limit`,
      );
    }
    chunks.push(next.value);
  }
  const content: Uint8Array = new Uint8Array(length);
  let offset: number = 0;
  for (const chunk of chunks) {
    content.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return decodeUtf8(content);
};

const decodeUtf8 = (content: Uint8Array): string =>
  UTF8_DECODER.decode(content);

/** Every operation of one document, whose path items may lie in several files. */
const operationsOf = (parts: INormalizedDocument[]): ISwaggerOperation[] => {
  const operations: ISwaggerOperation[] = parts.flatMap(partOperationsOf);
  operations.sort((left, right) => {
    const leftTarget: string = `${left.method}:${left.path}`;
    const rightTarget: string = `${right.method}:${right.path}`;
    // Code-unit order, never locale order: collation treats canonically
    // equivalent spellings as equal, which can leave two identical targets
    // apart and hide the duplicate the next loop looks for.
    return leftTarget < rightTarget ? -1 : leftTarget > rightTarget ? 1 : 0;
  });
  for (let index: number = 1; index < operations.length; index++) {
    const previous: ISwaggerOperation = operations[index - 1]!;
    const current: ISwaggerOperation = operations[index]!;
    if (
      `${previous.method}:${previous.path}` ===
      `${current.method}:${current.path}`
    )
      throw new Error(
        `OpenAPI operation '${current.method} ${current.path}' is declared more than once`,
      );
  }
  return operations;
};

const partOperationsOf = (
  normalized: INormalizedDocument,
): ISwaggerOperation[] => {
  const document = normalized.document;
  const defaultSecurity = canonicalSecurity(document.security ?? []);
  const resolvedTargets = new Map<string, unknown>();
  const operations: ISwaggerOperation[] = [];
  for (const [operationPath, item] of Object.entries(document.paths ?? {})) {
    for (const method of METHODS) {
      const operation: OpenApi.IOperation | undefined = item[method];
      if (operation !== undefined)
        operations.push(
          operationOf(
            method,
            operationPath,
            operation,
            item,
            normalized,
            defaultSecurity,
            resolvedTargets,
          ),
        );
    }
    for (const [method, operation] of Object.entries(
      item.additionalOperations ?? {},
    ))
      operations.push(
        operationOf(
          method,
          operationPath,
          operation,
          item,
          normalized,
          defaultSecurity,
          resolvedTargets,
        ),
      );
  }
  return operations;
};

const operationOf = (
  method: string,
  operationPath: string,
  operation: OpenApi.IOperation,
  item: OpenApi.IPath,
  normalized: INormalizedDocument,
  defaultSecurity: Record<string, string[]>[],
  resolvedTargets: Map<string, unknown>,
): ISwaggerOperation => {
  if (!operationPath.startsWith("/"))
    throw new Error(
      `OpenAPI path '${operationPath}' must start with '/' to form an operation target`,
    );
  if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(method) === false)
    throw new Error(
      `OpenAPI method '${method}' cannot form a '<METHOD>:<path>' target`,
    );
  const document = normalized.document;
  const servers = operation.servers ?? item.servers ?? document.servers;
  const security =
    operation.security !== undefined
      ? canonicalSecurity(operation.security)
      : defaultSecurity;
  const schemes = document.components?.securitySchemes ?? {};
  const usedSchemes = Object.fromEntries(
    [
      ...new Set(security.flatMap((requirement) => Object.keys(requirement))),
    ].map((name) => [name, schemes[name]]),
  );
  // Resolve on original holders before copying: literal-position provenance is
  // keyed by object identity. Inheritance is represented outside the written
  // operation so explicit equivalent overrides cannot duplicate its contract.
  const resolved = withResolvedReferences(
    operation,
    normalized,
    resolvedTargets,
  ) as Record<string, unknown>;
  const { servers: _servers, security: _security, ...content } = resolved;
  return {
    method: method.toUpperCase(),
    path: operationPath,
    digest: canonicalDigest({
      operation: content,
      servers: literalValue(servers?.length ? servers : [{ url: "/" }]),
      security,
      securitySchemes: withResolvedReferences(
        usedSchemes,
        normalized,
        resolvedTargets,
      ),
    }),
  };
};

/**
 * Canonicalizes only security's unordered OR alternatives and required scopes.
 *
 * Scheme keys within one alternative remain an AND. Empty alternatives remain
 * distinct from removing authentication with an empty list; all other arrays,
 * including server preference and literal payloads, retain their written
 * order.
 */
const canonicalSecurity = (
  security: Record<string, string[]>[],
): Record<string, string[]>[] => {
  const alternatives = new Map<string, Record<string, string[]>>();
  for (const requirement of security) {
    const canonical = Object.fromEntries(
      Object.entries(requirement).map(([name, scopes]) => [
        name,
        [...new Set(scopes)].sort(),
      ]),
    );
    alternatives.set(canonicalDigest(canonical), canonical);
  }
  return [...alternatives.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, requirement]) => requirement);
};

/**
 * Redacts remote URL presentation even when a URL is not parseable.
 *
 * The complete configured spelling is replaced before scanning reflected URLs.
 * Lexical authority/query/fragment boundaries also protect malformed host and
 * percent escapes that the URL parser would reject. This changes only error
 * text; transport requests and returned source/cache identities stay
 * untouched.
 */
const redactSwaggerUrls = (message: string, source: string): string => {
  const display = (value: string): string => {
    const suffix = value.search(/[?#]/u);
    const base = suffix < 0 ? value : value.slice(0, suffix);
    const scheme = base.indexOf("://");
    if (scheme < 0) return "<redacted URL>";
    const start = scheme + 3;
    const slash = base.indexOf("/", start);
    const end = slash < 0 ? base.length : slash;
    const user = base.lastIndexOf("@", end);
    let authority = base.slice(start);
    if (user >= start) authority = "***@" + base.slice(user + 1);
    else
      try {
        new URL(base.slice(0, end));
      } catch {
        // A malformed authority can be truncated userinfo. It has no safe host.
        authority = "[redacted]" + base.slice(end);
      }
    return base.slice(0, start) + authority + (suffix < 0 ? "" : "?[redacted]");
  };
  return message
    .replaceAll(source, display(source))
    .replace(/https?:\/\/[^\s"'<>]+/giu, display);
};

/**
 * Replaces every local `$ref` into `components` with what it names.
 *
 * The converter preserves references rather than inlining them, so an operation
 * is often no more than `{"$ref": "#/components/schemas/IMember"}` where its
 * request and response bodies should be. A digest over the operation as written
 * therefore covers the name of a contract and not the contract, and changing
 * every property of a DTO expires no review of the endpoint that carries it.
 * That is the failure this feature exists to remove, on the artifact kind whose
 * whole content lives behind a reference.
 *
 * Any pointer under `#/components/` is followed, not only one into `schemas`,
 * because a request body, a response, a parameter, a header, a callback and a
 * link are all declarable there and each is part of the operation a reviewer
 * read. The converter inlines some of them and copies the others. A pointer
 * anywhere else is left as written: `#/paths/...` would fold one operation's
 * content into another's and reintroduce the cross-expiry this replaces.
 *
 * Siblings of a `$ref` are kept and override what it resolves to, which is what
 * OpenAPI 3.1 says they do. A reference already open on the path above is left
 * as written. The guard uses the decoded pointer, so percent-encoded and plain
 * spellings of the same recursive component stop at the same boundary. Two
 * operations reaching one cycle by different routes can still differ. An
 * undeclared or malformed reference is left as written too: a broken document
 * is not a digest question, and inventing an empty schema for it would make two
 * different broken documents agree. Normalization retains the original pointer
 * identity behind private schema aliases, so a version converter cannot change
 * the recursion boundary or bind an unresolved reference to an unrelated
 * component. Literal example, default, const, enum and extension values are
 * hashed as data, not dereferenced.
 */
const withResolvedReferences = (
  value: unknown,
  normalized: INormalizedDocument,
  resolvedTargets: Map<string, unknown> = new Map<string, unknown>(),
): unknown =>
  resolveReferences(value, normalized, new Set<string>(), resolvedTargets)
    .value;

/**
 * Recursively resolves `$ref` targets while memoizing strictly acyclic
 * component targets for the current document.
 *
 * A target is cached only when resolving its full subtree encountered no open
 * ancestor pointer (`hitCycle === false`). That guarantees the target's
 * reachable graph is a finite acyclic DAG, so no ancestor in any later call can
 * ever be reached from it and cyclic routes remain exact.
 */
const resolveReferences = (
  value: unknown,
  normalized: INormalizedDocument,
  open: Set<string>,
  resolvedTargets: Map<string, unknown>,
): { value: unknown; hitCycle: boolean } => {
  if (value === null || typeof value !== "object")
    return { value, hitCycle: false };
  if (Array.isArray(value)) {
    let hitCycle = false;
    const out = value.map((element) => {
      const child = resolveReferences(
        element,
        normalized,
        open,
        resolvedTargets,
      );
      if (child.hitCycle) hitCycle = true;
      return child.value;
    });
    return { value: out, hitCycle };
  }
  // The converter writes the attributes a reference does not have as undefined.
  // Such a key says nothing, so it must not override the target's own.
  const entries: Array<[string, unknown]> = Object.entries(
    value as Record<string, unknown>,
  ).filter(([, element]) => element !== undefined);
  const reference: unknown = (value as Record<string, unknown>)["$ref"];
  const preserved =
    typeof reference === "string"
      ? normalized.referenceAt(reference)
      : undefined;
  const target = preserved?.target;
  const cyclicReference = target !== undefined && open.has(target.pointer);
  if (target === undefined || cyclicReference) {
    let hitCycle = cyclicReference;
    const out: Record<string, unknown> = {};
    for (const [key, element] of entries) {
      if (key === "$ref" && preserved !== undefined) {
        out[key] = preserved.reference;
      } else if (normalized.isLiteral(value, key) || key.startsWith("x-")) {
        out[key] = literalValue(element);
      } else {
        const child = resolveReferences(
          element,
          normalized,
          open,
          resolvedTargets,
        );
        if (child.hitCycle) hitCycle = true;
        out[key] = child.value;
      }
    }
    return { value: out, hitCycle };
  }
  const hasSiblings = entries.length > 1;
  const hasCached = resolvedTargets.has(target.pointer);
  if (hasCached && !hasSiblings)
    return { value: resolvedTargets.get(target.pointer), hitCycle: false };
  open.add(target.pointer);
  try {
    let resolved: unknown;
    let hitCycle = false;
    if (hasCached) {
      resolved = resolvedTargets.get(target.pointer);
    } else {
      const targetResult = resolveReferences(
        target.value,
        normalized,
        open,
        resolvedTargets,
      );
      resolved = targetResult.value;
      hitCycle = targetResult.hitCycle;
      if (!targetResult.hitCycle) resolvedTargets.set(target.pointer, resolved);
    }
    if (!hasSiblings) return { value: resolved, hitCycle };
    const siblings: Record<string, unknown> = {};
    for (const [key, element] of entries) {
      if (key === "$ref") continue;
      if (normalized.isLiteral(value, key) || key.startsWith("x-")) {
        siblings[key] = literalValue(element);
      } else {
        const child = resolveReferences(
          element,
          normalized,
          open,
          resolvedTargets,
        );
        if (child.hitCycle) hitCycle = true;
        siblings[key] = child.value;
      }
    }
    if (resolved === null || typeof resolved !== "object")
      return { value: siblings, hitCycle };
    return {
      value: {
        ...(resolved as Record<string, unknown>),
        ...siblings,
      },
      hitCycle,
    };
  } finally {
    open.delete(target.pointer);
  }
};

/**
 * Copies data without interpreting `$ref`, refusing non-JSON object cycles.
 *
 * Each occurrence contributes its JSON value, even when YAML anchors share an
 * acyclic child. The active path is released in finally; the allocated value
 * lasts through hashing. This is not a total memory or depth bound.
 */
const literalValue = (
  value: unknown,
  open: Set<object> = new Set<object>(),
): unknown => {
  if (value === null || typeof value !== "object") return value;
  if (open.has(value))
    throw new Error("a Swagger literal value contains an object cycle");
  open.add(value);
  try {
    return Array.isArray(value)
      ? value.map((element) => literalValue(element, open))
      : Object.fromEntries(
          Object.entries(value).map(([key, element]) => [
            key,
            literalValue(element, open),
          ]),
        );
  } finally {
    open.delete(value);
  }
};

const COMPONENT_REFERENCE_PREFIX = "/components/";

/** Reads one local URI fragment that names a component, or nothing. */
const componentAt = (
  components: Record<string, unknown>,
  reference: string,
): { pointer: string; value: unknown } | undefined => {
  const found = valueAt({ components }, reference);
  return found?.pointer.startsWith(COMPONENT_REFERENCE_PREFIX)
    ? found
    : undefined;
};

/**
 * Reads one local URI fragment of a document, or nothing.
 *
 * RFC 6901 URI decoding precedes tokenization: %2F separates pointer tokens,
 * while ~1 names a slash inside one token. Malformed URI or tilde escapes name
 * nothing; the caller preserves their original reference rather than selecting
 * a literal property with invalid pointer syntax. Tokens are decoded once and
 * remain case-sensitive, without Unicode normalization.
 *
 * Own object members and canonical unsigned array indices can be selected.
 * Inherited properties, leading-zero indices, array append and absent elements
 * cannot. The decoded pointer also identifies the recursion guard independently
 * of percent-escape spelling. Walking costs the fragment length plus its token
 * count and retains only this lookup's tokens and result.
 */
const valueAt = (
  document: Record<string, unknown>,
  reference: string,
): { pointer: string; value: unknown } | undefined => {
  if (!reference.startsWith("#")) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(reference.slice(1));
  } catch {
    return undefined;
  }
  if (!pointer.startsWith("/")) return undefined;
  const tokens: string[] = pointer.slice(1).split("/");
  let current: unknown = document;
  for (const token of tokens) {
    if (/~(?:[^01]|$)/u.test(token)) return undefined;
    const segment: string = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (current === null || typeof current !== "object") return undefined;
    if (
      Array.isArray(current) &&
      /^(?:0|[1-9][0-9]*)$/u.test(segment) === false
    )
      return undefined;
    if (!Object.hasOwn(current as Record<string, unknown>, segment))
      return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current === undefined ? undefined : { pointer, value: current };
};

const isInventory = (
  value: ISwaggerDocumentInventory | ISwaggerDocumentProblem,
): value is ISwaggerDocumentInventory => "operations" in value;

const isProblem = (
  value: ISwaggerDocumentInventory | ISwaggerDocumentProblem,
): value is ISwaggerDocumentProblem => "message" in value;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
