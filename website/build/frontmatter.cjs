const fs = require("fs");
const path = require("path");

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---/;

/** Strip one pair of matching single or double quotes around a trimmed value. */
const unquote = (value) =>
  value.trim().replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, "$1$2");

/**
 * Parse YAML-like front matter shared by website blog posts and slide decks.
 *
 * Supports scalar keys (including hyphenated names), matched single or double
 * quotes, and bullet lists under an empty key. A list line that does not follow
 * a list key is ignored instead of mutating a scalar value.
 */
const parseFrontmatter = (content) => {
  const match = content.match(FRONTMATTER_PATTERN);
  if (!match) return {};

  const metadata = {};
  let listKey = null;
  for (const rawLine of match[1].split(/\r?\n/)) {
    if (!rawLine.trim()) continue;

    const listMatch = rawLine.match(/^\s*-\s+(.*)$/);
    if (listMatch && listKey !== null && Array.isArray(metadata[listKey])) {
      metadata[listKey].push(unquote(listMatch[1]));
      continue;
    }

    const keyValueMatch = rawLine.match(/^\s*([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!keyValueMatch) continue;

    const [, key, rawValue] = keyValueMatch;
    if (rawValue.trim() === "") {
      metadata[key] = [];
      listKey = key;
    } else {
      metadata[key] = unquote(rawValue);
      listKey = null;
    }
  }
  return metadata;
};

/** Resolve a website `src/...` content directory from repo root or `website/`. */
const resolveContentDirectory = (...segments) =>
  [
    path.join(process.cwd(), "src", ...segments),
    path.join(process.cwd(), "website", "src", ...segments),
    path.join(__dirname, "..", "src", ...segments),
  ].find((candidate) => fs.existsSync(candidate)) ??
  path.join(process.cwd(), "src", ...segments);

module.exports = {
  FRONTMATTER_PATTERN,
  parseFrontmatter,
  resolveContentDirectory,
};
