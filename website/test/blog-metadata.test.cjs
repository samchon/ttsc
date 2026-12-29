const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { parseFrontmatter, readBlogPosts } = require("../build/blog-metadata.cjs");
const slidesMetadata = require("../build/slides-metadata.cjs");

/**
 * Verifies the blog lists its posts by their own day and refuses a post without
 * one.
 *
 * The feed once gave such a post the day of the build, so every build announced
 * it as new, and the card of the post stopped the build without its name.
 *
 * 1. Read a folder with two dated posts and a page without a title, and require
 *    the newest post first.
 * 2. Add a post with a missing, an empty or an unreadable date, and require an
 *    error that names the file.
 */
test("a post is listed by its own date", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-blog-"));
  const write = (name, lines) =>
    fs.writeFileSync(
      path.join(directory, name),
      ["---", ...lines, "---", "", "Text."].join("\n"),
    );
  try {
    write("a-old.mdx", ["title: Old", 'date: "2026-05-25"']);
    write("b-new.mdx", ["title: New", 'date: "2026-09-16"']);
    write("draft.mdx", ["layout: page"]);
    assert.deepEqual(
      readBlogPosts(directory).map((post) => post.slug),
      ["b-new", "a-old"],
    );
    for (const date of [[], ["date:"], ["date: soon"]]) {
      write("c-undated.mdx", ["title: Undated", ...date]);
      assert.throws(
        () => readBlogPosts(directory),
        /^Error: c-undated\.mdx: the front matter needs a date/,
        `accepted ${JSON.stringify(date)}`,
      );
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

/**
 * Verifies blog and slide metadata share one front-matter parser that keeps
 * every guard from both copies.
 *
 * 1. Parse front matter holding hyphenated keys, matched single/double quotes,
 *    unmatched quotes, YAML lists, and a list item following a scalar key.
 * 2. Assert both blog and slide modules produce identical parsed metadata
 *    without throwing on stray list lines.
 */
test("blog and slide front matter share one parser with all guards", () => {
  const source = [
    "---",
    "title: 'Single Quoted'",
    'description: "Double Quoted"',
    'og-image: "/images/card.png"',
    'partial: "unclosed',
    "scalar: value",
    "  - stray-after-scalar",
    "tags:",
    '  - "first"',
    "  - 'second'",
    "  - plain",
    "---",
    "",
    "Body.",
  ].join("\n");
  const expected = {
    title: "Single Quoted",
    description: "Double Quoted",
    "og-image": "/images/card.png",
    partial: '"unclosed',
    scalar: "value",
    tags: ["first", "second", "plain"],
  };
  assert.strictEqual(parseFrontmatter, slidesMetadata.parseFrontmatter);
  assert.deepEqual(parseFrontmatter(source), expected);
});
