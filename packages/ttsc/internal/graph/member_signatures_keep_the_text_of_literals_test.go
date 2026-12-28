package graph

import "testing"

// TestMemberSignaturesKeepTheTextOfLiterals verifies the outline of an object
// member collapses the space between tokens and none inside a string, template,
// regular expression or comment, also where the text ends inside one.
//
// The outline is cut where a body begins, which can be inside a template.
// Space inside a literal is part of its value.
//
//  1. Compact members with each kind of literal, closed and open.
//  2. Compact divisions, which begin like a regular expression.
//  3. Find the first code of a text for offsets outside of it.
//
// @evidence contracts/testing.md#behavioral-verification The scanner of the outline runs over literal texts, and each result is compared as a whole.
// @evidence contracts/testing.md#independent-expectations Each expected text is the input with every run of space outside a literal replaced by one, as the grammar of the language delimits literals.
// @evidence contracts/testing.md#distinguishing-cases Escaped quotes, an escaped slash and a slash in a class do not close their literal. Every open literal has a closed twin, and a division has no flags.
// @evidence contracts/testing.md#execution-ownership The functions are called in this process with values of the test. No file or process is involved.
func TestMemberSignaturesKeepTheTextOfLiterals(t *testing.T) {
  for _, row := range [][2]string{
    {`a:  'it\'s  so'  ,`, `a: 'it\'s  so' ,`},
    {`a:  "open  end`, `a: "open  end`},
    {"a:  `one \\`  two`,  b", "a: `one \\`  two`, b"},
    {"a:  `open \\`  end", "a: `open \\`  end"},
    {`a  /*  two  */  : 1`, `a /*  two  */ : 1`},
    {`a  /*  open  end`, `a /*  open  end`},
    {`a: 1  //  open  end`, `a: 1 //  open  end`},
    {`a:  /[/  ]\/  x/gi  ,`, `a: /[/  ]\/  x/gi ,`},
    {`a:  4  /  2`, `a: 4 / 2`},
    {"a:  4  /  2\n/  1", "a: 4 / 2 / 1"},
    {"a:\u2028\u2029 1", "a: 1"},
  } {
    if got := compactObjectMemberSignature(row[0]); got != row[1] {
      t.Errorf("%q became %q, want %q", row[0], got, row[1])
    }
  }
  for offset, want := range map[int]int{-1: 0, 0: 2, 3: 3, 9: 9} {
    if got := FirstCodeOffset("  a", offset); got != want {
      t.Errorf("the first code after %d is at %d, want %d", offset, got, want)
    }
  }
}
