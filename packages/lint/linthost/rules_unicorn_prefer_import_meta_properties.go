// unicorn/prefer-import-meta-properties: the legacy
// `fileURLToPath(import.meta.url)` pattern was the only way to obtain
// the on-disk path of the current ES module before Node added the
// dedicated `import.meta.dirname` and `import.meta.filename`
// properties. Once those exist, the workaround is pure noise — it
// imports `url` for one call and adds a layer the reader has to
// translate back to "the current file's directory / filename".
//
// The rule reports
//
//   - `fileURLToPath(import.meta.url)` and
//     `fileURLToPath(new URL(import.meta.url))`, which are the file name;
//   - `fileURLToPath(new URL(".", import.meta.url))`, also with `"./"`, which is
//     the directory;
//   - `path.dirname(file)`, where `file` is `import.meta.filename`, one of the
//     file names above or a variable that keeps one. A file name written inside
//     the call is not reported again.
//
// `fileURLToPath`, `URL` and `dirname` have to be those of Node.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-import-meta-properties.md
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferImportMetaProperties struct{}

func (unicornPreferImportMetaProperties) Name() string {
  return "unicorn/prefer-import-meta-properties"
}
func (unicornPreferImportMetaProperties) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferImportMetaProperties) Check(ctx *Context, node *shimast.Node) {
  switch {
  case unicornMakesModuleFilename(ctx, node):
    if argument, call := outsideWrappers(node); call != nil && unicornDirnameArgument(ctx, call) == argument {
      return
    }
    ctx.Report(node, "Prefer `import.meta.filename` over `fileURLToPath(import.meta.url)`.")
  case unicornMakesModuleDirname(ctx, node):
    ctx.Report(node, "Prefer `import.meta.dirname` over computing the directory of the module.")
  }
}

// unicornMakesModuleFilename reports whether node computes the path of the
// module from its URL.
func unicornMakesModuleFilename(ctx *Context, node *shimast.Node) bool {
  url := unicornFileURLArgument(ctx, node)
  if url == nil {
    return false
  }
  if parts := unicornURLArguments(ctx, url); len(parts) == 1 {
    url = parts[0]
  }
  return unicornReadsImportMeta(url, "url")
}

// unicornMakesModuleDirname reports whether node computes the directory of the
// module.
func unicornMakesModuleDirname(ctx *Context, node *shimast.Node) bool {
  if url := unicornFileURLArgument(ctx, node); url != nil {
    parts := unicornURLArguments(ctx, url)
    if len(parts) != 2 || !unicornReadsImportMeta(parts[1], "url") {
      return false
    }
    directory := stringLiteralText(stripParens(parts[0]))
    return directory == "." || directory == "./"
  }
  argument := unicornDirnameArgument(ctx, node)
  if argument == nil {
    return false
  }
  file := tracedValue(ctx, argument)
  return unicornReadsImportMeta(file, "filename") || unicornMakesModuleFilename(ctx, file)
}

// unicornFileURLArgument returns the only argument of a call of
// `fileURLToPath`, or nil for any other node.
func unicornFileURLArgument(ctx *Context, node *shimast.Node) *shimast.Node {
  if node == nil || node.Kind != shimast.KindCallExpression || hasQuestionDot(node) || len(node.Arguments()) != 1 {
    return nil
  }
  // The shape comes first, so an ordinary call asks no scope.
  url := unwrapReferenceExpression(node.Arguments()[0])
  if url.Kind != shimast.KindPropertyAccessExpression && url.Kind != shimast.KindNewExpression ||
    !readsNodeGlobal(ctx, node.Expression(), "fileURLToPath", "url", "fileURLToPath") {
    return nil
  }
  return url
}

// unicornDirnameArgument returns the only argument of a call of `dirname` of
// `node:path`, or nil for any other node.
func unicornDirnameArgument(ctx *Context, node *shimast.Node) *shimast.Node {
  if node.Kind != shimast.KindCallExpression || hasQuestionDot(node) || len(node.Arguments()) != 1 {
    return nil
  }
  source := securityModulePathOf(ctx, node.Expression())
  if source == nil || strings.TrimPrefix(source.module, "node:") != "path" || !slices.Equal(source.path, []string{"dirname"}) {
    return nil
  }
  return node.Arguments()[0]
}

// unicornURLArguments returns the arguments of `new URL(…)`, or nil for any
// other node.
func unicornURLArguments(ctx *Context, node *shimast.Node) []*shimast.Node {
  node = stripParens(node)
  if node.Kind != shimast.KindNewExpression || !readsNodeGlobal(ctx, node.Expression(), "URL", "url", "URL") {
    return nil
  }
  return node.Arguments()
}

// unicornReadsImportMeta reports whether node is `import.meta.<property>`.
func unicornReadsImportMeta(node *shimast.Node, property string) bool {
  receiver, name, ok := propertyAccessParts(unwrapReferenceExpression(node))
  if !ok || name != property {
    return false
  }
  meta := stripParens(receiver)
  return meta.Kind == shimast.KindMetaProperty && meta.AsMetaProperty().KeywordToken == shimast.KindImportKeyword
}

func init() {
  Register(unicornPreferImportMetaProperties{})
}
