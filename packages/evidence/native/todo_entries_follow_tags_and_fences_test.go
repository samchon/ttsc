package evidence

import (
  "reflect"
  "testing"
)

/**
 * Verifies which lines of a block belong to a todo entry.
 *
 * A fence shown before any todo documents the tag, while a fence inside an
 * entry is part of the debt it explains.
 *
 *  1. Read blocks with every boundary the tag name can have.
 *  2. Put a fenced todo before and inside a real one.
 *
 * @evidence contracts/testing.md#behavioral-verification todoEntries returns the complete list of entries of each block.
 * @evidence contracts/testing.md#independent-expectations Every entry is a literal, joined by one space from the lines a reader assigns to it.
 * @evidence contracts/testing.md#distinguishing-cases A tab, a space, the end of the line and a longer name follow the tag. A blank line does not end an entry and another tag does.
 * @evidence contracts/testing.md#execution-ownership TestTodoEntriesFollowTagsAndFences is a Go unit entry that calls the scanner in the native test process.
 */
func TestTodoEntriesFollowTagsAndFences(t *testing.T) {
  for comment, want := range map[string][]string{
    "/** @todo\tdo it */":                                             {"do it"},
    "/** @TODO */":                                                    {""},
    "/** @todos do it */":                                             {},
    "/** Prose about @todo. */":                                       {},
    "/**\n * @todo a\n *\n * b\n * @see c\n * d\n * @todo e\n */":     {"a b", "e"},
    "/**\n * ```\n * @todo no\n * ```\n * @todo yes\n */":             {"yes"},
    "/**\n * @todo a\n * ```ts\n * @todo no\n *\n * ```\n * b\n */":   {"a ```ts @todo no ``` b"},
    "/**\r\n * @todo a\r\n * b\r\n */":                                {"a b"},
  } {
    if got := todoEntries(comment); !reflect.DeepEqual(got, want) {
      t.Errorf("%q holds %q, want %q", comment, got, want)
    }
  }
}
