package graph

import (
  "slices"
  "testing"
)

// TestNodesCarryTheProseOfTheirDocumentation verifies each node carries what
// the documentation comment of its declaration says before the first tag,
// wherever that comment stands.
//
// A reader of source lines can only guess which comment belongs to a
// declaration. It misses one before a decorator and one on the line of the
// declaration, and it takes the comment of another declaration that ends on the
// line above. The compiler knows the owner of each comment.
//
//  1. Build declarations whose comment stands on the line above, on the same
//     line, behind an empty line, and before a line comment, a block comment
//     or a decorator.
//  2. Give a comment several lines, a link, a tag, only a tag, and a second
//     comment behind it. Leave others with a comment that documents nothing.
//  3. Document an overload and not its implementation, both of them, and one
//     statement with two variables.
//  4. Require the literal text of every node that has one, and no other node.
//
// @evidence contracts/testing.md#behavioral-verification The production Build runs over a real Program, and the text of every declaration in the graph is compared in one list.
// @evidence contracts/testing.md#independent-expectations The texts are read off the authored comments by the rules of TypeScript: the nearest documentation comment in front of a declaration describes it, and its first tag ends the prose.
// @evidence contracts/testing.md#distinguishing-cases Every place and form of a comment is one declaration. Those with a block comment, a line comment, a tag alone or the comment of their neighbour must be absent from the list.
// @evidence contracts/testing.md#execution-ownership The case compiles its own files in this process. The dump and the serve protocol carry the field in the contract case of ttscgraph.
func TestNodesCarryTheProseOfTheirDocumentation(t *testing.T) {
  fixture := buildSources(t, map[string]string{"shop.ts": `
declare function mark(value: unknown, context: unknown): void;

/** On the line above. Then more. */
export const above = 1;

/** On the same line. */ export const beside = 1;

/** Behind a gap. */

// A note of the author.

export const gap = 1;

/** Before a block comment. */
/* A note of the author. */
export const plain = 1;

/** Before the decorator. */
@mark
export class Decorated {
  /**
   * Over two
   * lines with {@link above}.
   *
   * A second paragraph.
   *
   * @returns Nothing.
   */
  @mark
  run(): void {}

  /** Of a property. */ size = 1;
}

/** @internal */
export const tagged = 1;

/** Farther away. */
/** Nearest. */
export const twice = 1;

/* No documentation. */
export const block = 1;

// No documentation.
export const line = 1;

/** Of the first neighbour. */
export const first = 1; /* tail */
export const second = 1;

/** Of the overload. */
export function overloaded(value: string): void;
export function overloaded(value: number): void;
export function overloaded(value: unknown): void {}

/** Of the declared one. */
export function documented(value: string): void;
/** Of the implementation. */
export function documented(value: unknown): void {}

/** Of both. */
export const left = 1, right = 2;
`})

  found := []string{}
  for id, node := range fixture.graph.Nodes {
    if node.Doc != "" {
      found = append(found, fixture.name(id)+": "+node.Doc)
    }
  }
  slices.Sort(found)
  requireList(t, "the documentation of the declarations", found, []string{
    "Decorated.run: Over two lines with {@link above}. A second paragraph.",
    "Decorated.size: Of a property.",
    "Decorated: Before the decorator.",
    "above: On the line above. Then more.",
    "beside: On the same line.",
    "documented: Of the declared one.",
    "first: Of the first neighbour.",
    "gap: Behind a gap.",
    "left: Of both.",
    "overloaded: Of the overload.",
    "plain: Before a block comment.",
    "right: Of both.",
    "twice: Nearest.",
  })
}
