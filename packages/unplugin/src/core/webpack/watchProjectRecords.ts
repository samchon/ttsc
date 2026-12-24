/**
 * Let a webpack or Rspack watch session hear the files in the adapter's record
 * directories (samchon/ttsc#2810).
 *
 * A module depends on its signals, and Watchpack still drops every file that
 * `watchOptions.ignored` covers. The signals live below `node_modules`, which
 * Rspack ignores unless the caller says otherwise, and which many webpack
 * configurations ignore, Next.js's among them. The session then never runs a
 * module for a changed type.
 *
 * The session's options get a pattern that passes over the record directories
 * and answers for every other path as the configured one does. Watchpack reads
 * a glob through `glob-to-regexp`, so a glob is translated by the same rules.
 * Every configured form gets the exemption, because no test path could tell
 * whether one covers a signal: it may look at the extension alone
 * (samchon/ttsc#2859).
 *
 * @param watching The compiler's active session, whose public options are
 *   replaced before its first watch. Its caller's own object stays as it was.
 * @param directories The absolute record directories.
 * @evidence contracts/common.md#principled-implementation Only the record directories leave the ignored set, so the host hears the dependencies its modules named and nothing else new.
 * @evidence contracts/common.md#clear-and-simple-design Every declarative form becomes one regular expression with one exemption in front; a function is asked after the same exemption.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the published options of the session change. No watcher, method or internal invalidation of the host is touched.
 * @evidence contracts/common.md#meaningful-documentation The prose states which default hides the signals, what stays ignored and why globs are translated.
 * @evidence contracts/portability.md#os-neutral-implementation Watchpack compares paths with slashes and other watchers natively, so the exemption accepts both separators.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the pattern's text per session, and one prefix test more for each path the watcher asks about.
 * @evidence contracts/performance.md#reuse-equivalent-work Options made here stay the same object in the session's later builds, which keeps what Watchpack derived from them. So do options that ignore nothing or hold no known form.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The options belong to the session and are remembered weakly.
 */
export function watchProjectRecords(
  watching: { watchOptions?: { ignored?: unknown } } | undefined,
  directories: readonly string[],
): void {
  if (watching?.watchOptions === undefined) return;
  const options = watching.watchOptions;
  const records = insideOf(directories);
  if (ADMITTED.get(options) === records) return;
  const ignored = without(options.ignored, records);
  if (ignored === undefined) return;
  watching.watchOptions = { ...options, ignored };
  ADMITTED.set(watching.watchOptions, records);
}

/** The options made here, each with the directories it lets through. */
const ADMITTED = new WeakMap<object, string>();

/** What `ignored` covers outside the records, or nothing if it covers nothing. */
function without(
  ignored: unknown,
  records: string,
): RegExp | ((file: string) => boolean) | undefined {
  if (typeof ignored === "function") {
    const ignores = ignored as (file: string) => boolean;
    const recorded = new RegExp(`^(?:${records})`);
    return (file) => !recorded.test(file) && ignores(file);
  }
  const pattern = patternOf(ignored);
  return (
    pattern &&
    new RegExp(`^(?!${records})[\\s\\S]*?(?:${pattern.source})`, pattern.flags)
  );
}

/**
 * One expression for a declarative `ignored`, or none if it ignores nothing or
 * is no form of the option, which the bundler itself reports.
 */
function patternOf(ignored: unknown): RegExp | undefined {
  // A global or sticky expression remembers where its last test ended, and a
  // sticky one matches only there: at the start of every path, once it forgets.
  if (ignored instanceof RegExp)
    return new RegExp(
      ignored.sticky ? `^(?:${ignored.source})` : ignored.source,
      ignored.flags.replace(/[gy]/g, ""),
    );
  const values: unknown[] = Array.isArray(ignored) ? ignored : [ignored];
  if (!values.every((glob) => typeof glob === "string")) return undefined;
  const globs = values.filter((glob) => glob.length !== 0);
  return globs.length === 0
    ? undefined
    : new RegExp(globs.map((glob) => `^${globSource(glob)}(?:$|/)`).join("|"));
}

/**
 * The source of a glob as `glob-to-regexp` 0.4 writes it with `extended` and
 * `globstar`, the options Watchpack passes.
 */
function globSource(glob: string): string {
  let grouped = false;
  return glob.replace(
    /((?<=^|\/)\*{2,}(?:\/|$))|\*+|[/$^+.()=!|?{},]/g,
    (token: string, globstar: string | undefined) => {
      if (globstar !== undefined) return "(?:[^/]*(?:/|$))*";
      if (token.startsWith("*")) return "[^/]*";
      if (token === "?") return ".";
      if (token === "{" || token === "}") {
        grouped = token === "{";
        return grouped ? "(?:" : ")";
      }
      if (token === ",") return grouped ? "|" : ",";
      return `\\${token}`;
    },
  );
}

/** Alternatives for the start of every path inside one of the directories. */
function insideOf(directories: readonly string[]): string {
  const separator = "(?:\\\\|/)";
  return directories
    .map((directory) =>
      [...slashed(directory).split("/"), ""]
        .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"))
        .join(separator),
    )
    .join("|");
}

function slashed(file: string): string {
  return file.replace(/\\/g, "/");
}
