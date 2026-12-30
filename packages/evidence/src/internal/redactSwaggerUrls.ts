/**
 * Redacts remote URL presentation even when a URL is not parseable.
 *
 * When a configured remote `source` is supplied, its complete spelling is
 * replaced before scanning reflected URLs. Lexical authority, query and
 * fragment boundaries also protect malformed hosts and percent escapes that
 * `new URL` rejects. This changes only error text; transport requests and
 * returned source/cache identities stay untouched.
 *
 * @internal
 */
export const redactSwaggerUrls = (message: string, source?: string): string => {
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
  const replaced =
    source !== undefined && source.includes("://")
      ? message.replaceAll(source, display(source))
      : message;
  return replaced.replace(/https?:\/\/[^\s"'<>]+/giu, display);
};
