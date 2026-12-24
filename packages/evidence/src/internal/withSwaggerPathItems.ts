import { fileURLToPath } from "node:url";

/** One parsed document and the absolute URL its relative references start at. */
interface ISwaggerLocation {
  location: string;
  document: any;
}

/**
 * Replaces every path item that is a reference with the path item it names.
 *
 * The version converter keeps such a path item as written, and it holds no
 * method. Its operations would be missing without a word, and a missing
 * operation owes no coverage. A chain is followed to its end, through other
 * documents too, and what the referring item writes itself wins.
 *
 * A reference inside a path item starts at the document that holds it, so
 * `#/components/schemas/User` names another schema there than it does here. The
 * answer is therefore one document per file that holds path items, this one
 * first: each keeps this document's version, servers and security, and takes
 * the definitions of its own file. A name only this document defines stays
 * visible, for what the referring item writes beside its reference.
 *
 * Every item is followed before a failure ends the document. The caller can
 * then name each document the outcome depends on, and the first failing path in
 * written order is the one reported.
 *
 * @param origin The configured document and its location.
 * @param read Reads and parses the document at one absolute URL. It is asked
 *   for every file a reference names, this document's own too, because an equal
 *   copy of this document elsewhere names the same file and not itself.
 * @param valueAt Reads one local URI fragment of a document.
 * @internal
 */
export const withSwaggerPathItems = async (
  origin: ISwaggerLocation,
  read: (location: string) => Promise<unknown>,
  valueAt: (
    document: any,
    reference: string,
  ) => { pointer: string; value: unknown } | undefined,
): Promise<any[]> => {
  const input: any = origin.document;
  const paths: unknown = input?.paths;
  if (paths === null || typeof paths !== "object") return [input];
  const entries: Array<[string, any]> = Object.entries(paths);
  if (!entries.some(([key, item]) => refers(key, item))) return [input];

  const settled = await Promise.allSettled(
    entries.map(([key, item]) => follow(key, item, origin, read, valueAt)),
  );
  const holders = new Map<string, ISwaggerLocation & { paths: any[] }>([
    [origin.location, { ...origin, paths: [] }],
  ]);
  settled.forEach((result, index) => {
    if (result.status === "rejected") throw result.reason;
    const { item, holder } = result.value;
    let group = holders.get(holder.location);
    if (group === undefined) {
      group = { ...holder, paths: [] };
      holders.set(holder.location, group);
    }
    group.paths.push([entries[index]![0], item]);
  });
  return [...holders.values()].map((group) => ({
    ...(group.location === origin.location
      ? input
      : withDefinitions(input, group.document)),
    paths: Object.fromEntries(group.paths),
  }));
};

const refers = (key: string, item: any): boolean =>
  typeof item?.$ref === "string" && !key.startsWith("x-");

const follow = async (
  key: string,
  written: any,
  origin: ISwaggerLocation,
  read: (location: string) => Promise<unknown>,
  valueAt: Parameters<typeof withSwaggerPathItems>[2],
): Promise<{ item: any; holder: ISwaggerLocation }> => {
  let item: any = written;
  let holder: ISwaggerLocation = origin;
  const followed = new Set<string>();
  while (refers(key, item)) {
    const { $ref: reference, ...own } = item as { $ref: string };
    const refusal = (reason: string): Error =>
      new Error(
        `OpenAPI path '${key}' refers to '${withoutSecrets(reference)}', which names no path item${reason}`,
      );
    const hash: number = reference.indexOf("#");
    const file: string = hash < 0 ? reference : reference.slice(0, hash);
    const fragment: string = hash < 0 ? "" : reference.slice(hash);
    if (file !== "")
      try {
        const location: string = referredLocation(holder.location, file);
        holder = { location, document: await read(location) };
      } catch (error) {
        throw refusal(
          `: ${withoutSecrets(error instanceof Error ? error.message : String(error))}`,
        );
      }
    const target =
      file !== "" && (fragment === "" || fragment === "#")
        ? { pointer: "", value: holder.document }
        : valueAt(holder.document, fragment);
    if (target === undefined || !isPathItem(target.value)) throw refusal("");
    const identity: string = `${holder.location}#${target.pointer}`;
    if (followed.has(identity)) throw refusal("");
    followed.add(identity);
    item = { ...target.value, ...own };
  }
  return { item, holder };
};

/**
 * Resolves the file part of a reference against the document that writes it.
 *
 * Both sides are URLs, so percent escapes and `..` mean what they mean in a
 * reference. A served document may not name a file of this machine.
 */
const referredLocation = (base: string, file: string): string => {
  const location: URL = new URL(file, base);
  if (
    location.protocol !== "http:" &&
    location.protocol !== "https:" &&
    !(location.protocol === "file:" && base.startsWith("file:"))
  )
    throw new Error("only local files and http: and https: URLs are supported");
  // One file has one location, whatever a file URL writes behind its path.
  if (location.protocol === "file:") {
    location.search = "";
    fileURLToPath(location);
  }
  return location.href;
};

/** A whole OpenAPI document is an object too, but it holds no method. */
const isPathItem = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !Object.hasOwn(value, "openapi") &&
  !Object.hasOwn(value, "swagger");

/** Puts another file's definitions before this document's own. */
const withDefinitions = (input: any, document: any): any => {
  const result: any = { ...input, webhooks: undefined };
  if (Object.hasOwn(input, "swagger")) {
    for (const key of ["definitions", "parameters", "responses"])
      result[key] = { ...input[key], ...document[key] };
    return result;
  }
  const kinds = new Set<string>(
    [input.components, document.components].flatMap((components) =>
      Object.keys(components ?? {}).filter((key) => !key.startsWith("x-")),
    ),
  );
  // Security names belong to the document an operation is served from.
  kinds.delete("securitySchemes");
  result.components = {
    securitySchemes: input.components?.securitySchemes,
    ...Object.fromEntries(
      [...kinds].map((kind) => [
        kind,
        { ...input.components?.[kind], ...document.components?.[kind] },
      ]),
    ),
  };
  return result;
};

/** Shows a URL without its userinfo, query and fragment. */
const withoutSecrets = (message: string): string =>
  message
    .replace(/(https?:\/\/)[^\s"'<>/?#]*@/giu, "$1***@")
    .replace(/(https?:\/\/[^\s"'<>?#]*)[?#][^\s"'<>]*/giu, "$1?[redacted]");
