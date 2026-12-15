package linthost

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// Verifies that spacing and line breaks reach a clean fixed point together.
//
// 1. Parse dirty and already formatted inputs with the real format config.
// 2. Apply the editor's atomic edits and reparse until no edit remains.
// 3. Compare with authored layouts and check every line of the reported case.
//
// @evidence contracts/testing.md#behavioral-verification TestFormatSyntaxLayout drives the format resolver, engine and shared edit selector on TypeScript files.
// @evidence contracts/testing.md#independent-expectations Authored strings specify token gaps and breaks. The report also has a column bound and protected fragments, without prescribing its conditional layout.
// @evidence contracts/testing.md#distinguishing-cases Exact fit and overflow, omitted loop clauses, typed parameters, operator families, comments and literal data distinguish legal breaks from changes to tokens. TestCommandFormatPassLimit owns faulty contributors.
// @evidence contracts/testing.md#execution-ownership This Go unit runs syntax rules in process on reparsed text without a compiler build or subprocess.
func TestFormatSyntaxLayout(t *testing.T) {
  root := t.TempDir()
  path := filepath.Join(root, "main.ts")
  format := func(width int, tabs bool) func(string) string {
    store, err := collectConfigStore(map[string]any{"format": map[string]any{
      "printWidth": width, "useTabs": tabs,
    }}, root, "")
    if err != nil {
      t.Fatal(err)
    }
    resolver, err := newFormatCommandResolver(store, root, "")
    if err != nil {
      t.Fatal(err)
    }
    engine := NewEngineWithResolver(resolver)
    engine.SetCurrentDirectory(root)
    return func(src string) string {
      for pass := 0; pass < maxFormatPasses; pass++ {
        file := parseTSFile(t, path, src)
        if len(file.Diagnostics()) != 0 {
          t.Fatalf("invalid syntax on pass %d: %s", pass, src)
        }
        next, edits := applyFindingFixesToText(src, filterFormatFindings(engine.Run([]*shimast.SourceFile{file}, nil)))
        if edits == 0 {
          return src
        }
        src = next
      }
      t.Errorf("did not converge: %q", src)
      return src
    }
  }
  normal := format(80, false)
  check := func(run func(string) string, input, want string) {
    t.Helper()
    if got := run(input + "\n"); got != want+"\n" {
      t.Errorf("%q: want %q, got %q", input, want, got)
    }
  }
  for _, op := range strings.Fields("+ - * / % ** < <= > >= == != === !== && || ?? & | ^ << >> >>> = += -= *= /= %= **= &= |= ^= <<= >>= >>>= &&= ||= ??=") {
    check(normal, "value"+op+"other;", "value "+op+" other;")
  }
  check(normal, "let n:number=0;", "let n: number = 0;")
  check(normal, "if(x){\n  run (1,2);\n}", "if (x) {\n  run(1, 2);\n}")
  check(normal, "const obj={ x:1 };", "const obj = { x: 1 };")
  check(normal, "const t=`a+=b:${x+y}`;", "const t = `a+=b:${x + y}`;")
  check(normal, "a??=b?.c??-d;", "a ??= b?.c ?? -d;")
  check(normal, "x=++i+ +j;", "x = ++i + +j;")
  check(normal, "for (let it = first;!it.equals(last); it = it.next()) n+=1;", "for (let it = first; !it.equals(last); it = it.next()) n += 1;")
  check(normal, "for (;;i++) n+=-i;", "for (;; i++) n += -i;")
  check(normal, "const re=/a=b:c/;", "const re = /a=b:c/;")
  check(normal, "const s=\"a+=b;!c\";", "const s = \"a+=b;!c\";")
  check(normal, "x  +   -y;", "x + -y;")
  check(normal, "x/*left*/+/*right*/y;", "x/*left*/+/*right*/y;")
  check(normal, "const f=(x:number)=>x+1;", "const f = (x: number) => x + 1;")
  const line = "const ok = firstCondition && secondCondition;"
  check(format(len(line), false), line, line)
  check(format(len(line)-1, true), line, "const ok = firstCondition &&\n\tsecondCondition;")
  narrow := format(36, false)
  check(narrow, "function f(left: number, right: number): void {}", "function f(\n  left: number,\n  right: number,\n): void {}")
  check(narrow, "function f(left: number, ...rest: number[]) {}", "function f(\n  left: number,\n  ...rest: number[]\n) {}")
  check(narrow, "if (ready) performLengthyOperation();", "if (ready)\n  performLengthyOperation();")
  check(narrow, "if (n > 0) performLengthyOperation();", "if (n > 0)\n  performLengthyOperation();")
  check(narrow, "for (let i = 0; i < upperBound; i++) sum += i;", "for (let i = 0; i < upperBound; i++)\n  sum += i;")
  check(narrow, "for (let i = 0; i < upperBounds; i++) sum += i;", "for (\n  let i = 0;\n  i < upperBounds;\n  i++\n)\n  sum += i;")
  check(narrow, "if (firstCondition && secondCondition) returnValue();", "if (\n  firstCondition &&\n  secondCondition\n)\n  returnValue();")
  report := "export function f(first: { equals(x: unknown): boolean; next(): any }, last: unknown, aVeryLongPredicateName: (x: number) => boolean): number {\n" +
    "  let n:number=0;\n  for (let it = first;!it.equals(last); it = it.next()) n+=1;\n" +
    "  if (aVeryLongPredicateName(n) && aVeryLongPredicateName(n + 1) && aVeryLongPredicateName(n + 2)) return n;\n" +
    "  for (let index: number = 0; index < 1000000 && aVeryLongPredicateName(index); index += 1) n += index;\n" +
    "  return n > 10 ? aVeryLongPredicateName(n) ? n * 2 : n * 3 : aVeryLongPredicateName(n) ? n : -n;\n}\n"
  got := normal(report)
  // Compare parsed structure and leaf text. A flattened conditional can
  // add grouping parentheses, and a broken list can add a trailing comma.
  syntax := func(src string) string {
    file := parseTSFile(t, path, src)
    var tree strings.Builder
    var visit func(*shimast.Node) bool
    visit = func(n *shimast.Node) bool {
      if n.Kind == shimast.KindParenthesizedExpression {
        return visit(n.AsParenthesizedExpression().Expression)
      }
      fmt.Fprintf(&tree, "(%d:", n.Kind)
      pos := tree.Len()
      n.ForEachChild(visit)
      if tree.Len() == pos {
        tree.WriteString(src[shimscanner.SkipTrivia(src, n.Pos()):n.End()])
      }
      tree.WriteByte(')')
      return false
    }
    for _, statement := range file.Statements.Nodes {
      visit(statement)
    }
    return tree.String()
  }
  if syntax(report) != syntax(got) {
    t.Fatalf("changed syntax: %s", got)
  }
  for _, width := range []int{32, 40, 60, 76, 79, 80, 81, 100, 120, 140, 141} {
    for _, tabs := range []bool{false, true} {
      run := format(width, tabs)
      for _, input := range []string{report, got, "while (ready && available && active) if (valid) run(value); else stop();\n", "for (const item of values) if (item.enabled) consume(item);\n"} {
        result := run(input)
        if syntax(result) != syntax(input) || run(result) != result {
          t.Errorf("width=%d tabs=%v: %q became %q", width, tabs, input, result)
        }
      }
    }
  }
  for _, line := range strings.Split(got, "\n") {
    if len(line) > 80 {
      t.Errorf("overflow: %s", line)
    }
  }
  for _, fragment := range []string{"first: { equals(x: unknown): boolean; next(): any },", "aVeryLongPredicateName: (x: number) => boolean,", "let n: number = 0;", "first; !it.equals(last);", "n += 1;", "index += 1", "return n > 10"} {
    if !strings.Contains(got, fragment) {
      t.Errorf("missing %q in %s", fragment, got)
    }
  }
}
