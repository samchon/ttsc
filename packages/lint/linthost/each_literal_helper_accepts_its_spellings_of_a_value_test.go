package linthost

import (
  "strconv"
  "strings"
  "testing"
)

// TestEachLiteralHelperAcceptsItsSpellingsOfAValue verifies from which spellings
// of a number or a text each helper reads the value, and that the value is right.
//
// Rules ask eight helpers for the value of an expression. Some look through a
// type assertion or a constant, some through parentheses only, and one takes no
// sign. A rule that changes its helper reads other spellings afterwards.
//
//  1. Parse one expression, for some rows behind a constant that it names.
//  2. Ask every helper for its value and compare the ones that know it.
//
// Words name the helpers: key referenceStaticPropertyKey, value constantValue,
// text staticTextOf, module unicornImportStyleStaticString, sentinel
// preferIncludesSentinelValue, zero preferFindIsZeroLiteral, literal
// isStaticPropertyKey and primitive spellsPrimitive.
//
// @evidence contracts/testing.md#behavioral-verification The parser of TypeScript-Go makes the expression, and the helpers that the rules call answer for it.
// @evidence contracts/testing.md#independent-expectations ECMAScript gives the value of each spelling: `-1.0` is the key "-1", a template with a number holds its digits, and `-0` as a key is "0". No specification tells which spellings a helper has to know. The words that a row leaves out record the answers of today, and a helper that learns one of them has no defect.
// @evidence contracts/testing.md#distinguishing-cases The rows of one value differ in a sign, parentheses, a fraction, an assertion or a constant alone, and a helper that does not know a spelling must be missing from the answer.
// @evidence contracts/testing.md#execution-ownership Each row parses one short text in the lint Go process without a Program.
func TestEachLiteralHelperAcceptsItsSpellingsOfAValue(t *testing.T) {
  for _, row := range []struct{ source, want string }{
    {"(1);", "key=1 value=1:number sentinel=1 literal primitive"},
    {"(-1);", "key=-1 value=-1:number sentinel=-1 literal"},
    {"((-1));", "key=-1 value=-1:number literal"},
    {"(-1.0);", "key=-1 value=-1:number sentinel=-1 literal"},
    {"(+1);", "key=1 value=1:number sentinel=1"},
    {"(0);", "key=0 value=0:number sentinel=0 zero literal primitive"},
    {"(+0);", "key=0 value=0:number sentinel=0 zero"},
    {"(-0);", "key=0 value=0:number sentinel=0 literal"},
    {"(1n);", "key=1 value=1n:bigint primitive"},

    {"('x');", "key=x value=x:string text=x module=x literal primitive"},
    {"(`x`);", "key=x value=x:string text=x module=x literal primitive"},
    {"(('x'));", "key=x value=x:string text=x module=x literal primitive"},
    {"('x' as const);", "key=x value=x:string primitive"},
    {"('x' + 'y');", "value=xy:string module=xy"},
    {"(`a${'b'}`);", "value=ab:string text=ab module=ab"},
    {"(`a${1}`);", "value=a1:string text=a1"},

    {"const a = 'x'; (a);", "value=x:string text=x primitive"},
    {"const a = 'x' as const; (a);", "value=x:string primitive"},
    {"let a = 'x'; a = f(); (a);", ""},
  } {
    file := parseTSFile(t, "/virtual/test.ts", row.source)
    ctx := &Context{File: file, fileMemo: &fileMemo{}}
    // The parentheses of the statement belong to the row, not to the expression.
    statements := file.Statements.Nodes
    node := statements[len(statements)-1].Expression().Expression()

    var got []string
    if key, known := referenceStaticPropertyKey(node); known {
      got = append(got, "key="+key)
    }
    if value, kind, known := constantValue(ctx, node); known {
      got = append(got, "value="+value+":"+kind)
    }
    if text, known := staticTextOf(ctx, node); known {
      got = append(got, "text="+text)
    }
    if module, known := unicornImportStyleStaticString(node); known {
      got = append(got, "module="+module)
    }
    if number, known := preferIncludesSentinelValue(node); known {
      got = append(got, "sentinel="+strconv.Itoa(number))
    }
    for _, reader := range []struct {
      name    string
      accepts bool
    }{
      {"zero", preferFindIsZeroLiteral(node)},
      {"literal", isStaticPropertyKey(node)},
      {"primitive", spellsPrimitive(ctx, node)},
    } {
      if reader.accepts {
        got = append(got, reader.name)
      }
    }
    if answer := strings.Join(got, " "); answer != row.want {
      t.Errorf("the last expression of %q is read as %q, want %q", row.source, answer, row.want)
    }
  }
}
