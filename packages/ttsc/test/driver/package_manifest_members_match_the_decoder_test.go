package driver_test

import (
  "encoding/json"
  "go/ast"
  "go/build"
  "go/parser"
  "go/token"
  "os"
  "path/filepath"
  "reflect"
  "regexp"
  "runtime"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/tsoptions"
)

// TestPackageManifestMembersMatchTheDecoder holds the recorded manifest members
// to the ones the linked compiler's `packagejson.Parse` decodes.
//
// ttsc proves a cached result by the members of a `package.json` the compiler
// reads. A compiler that reads one more would be served a stale build after an
// edit of it, while the TypeScript unit of the projection still agreed with
// itself.
//
//  1. Find the sources of the compiler this test is linked against through the
//     position of one of its functions.
//  2. Parse the decoder, and collect the tags of the value `Parse` decodes into,
//     through embedded structs, and the tags only nested values declare.
//  3. Require exactly the recorded members, in both lists.
//
// @evidence contracts/testing.md#behavioral-verification The Go parser reads the decoder that is compiled into this test.
// @evidence contracts/testing.md#independent-expectations The recorded members are literals that the TypeScript unit applies to the projection.
// @evidence contracts/testing.md#distinguishing-cases An added, a removed and a renamed member each change one list; a member that moves between levels changes both.
// @evidence contracts/testing.md#execution-ownership One in-process Go unit that reads the linked module's sources and starts no Go command.
func TestPackageManifestMembersMatchTheDecoder(t *testing.T) {
  text, err := os.ReadFile(filepath.Join("..", "fixtures", "unit", "package-manifest-members.json"))
  if err != nil {
    t.Fatal(err)
  }
  var recorded struct{ Read, Nested []string }
  if err := json.Unmarshal(text, &recorded); err != nil {
    t.Fatal(err)
  }

  linked := runtime.FuncForPC(reflect.ValueOf((*tsoptions.ParsedCommandLine).FileNames).Pointer())
  source, _ := linked.FileLine(linked.Entry())
  if !filepath.IsAbs(filepath.FromSlash(source)) {
    // Under -trimpath a module's file is named `module@version/file`. The
    // module cache spells an upper-case letter as `!` and its lower case.
    modules := os.Getenv("GOMODCACHE")
    if modules == "" {
      modules = filepath.Join(filepath.SplitList(build.Default.GOPATH)[0], "pkg", "mod")
    }
    module, file, _ := strings.Cut(source, "@")
    module = regexp.MustCompile("[A-Z]").ReplaceAllStringFunc(module, func(letter string) string {
      return "!" + strings.ToLower(letter)
    })
    source = filepath.Join(modules, module+"@"+file)
  }
  decoder := filepath.Join(filepath.Dir(filepath.Dir(filepath.FromSlash(source))), "packagejson")
  files, err := filepath.Glob(filepath.Join(decoder, "*.go"))
  if err != nil || len(files) == 0 {
    t.Fatalf("no decoder sources at %s: %v", decoder, err)
  }
  structs := map[string]*ast.StructType{}
  var decoded *ast.StructType
  for _, file := range files {
    if strings.HasSuffix(file, "_test.go") {
      continue
    }
    parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
    if err != nil {
      t.Fatal(err)
    }
    ast.Inspect(parsed, func(node ast.Node) bool {
      switch node := node.(type) {
      case *ast.TypeSpec:
        if body, ok := node.Type.(*ast.StructType); ok {
          structs[node.Name.Name] = body
        }
      case *ast.FuncDecl:
        if node.Name.Name != "Parse" || node.Recv != nil {
          return true
        }
        ast.Inspect(node.Body, func(inner ast.Node) bool {
          if value, ok := inner.(*ast.ValueSpec); ok && decoded == nil {
            decoded, _ = value.Type.(*ast.StructType)
          }
          return true
        })
      }
      return true
    })
  }
  if decoded == nil {
    t.Fatalf("Parse in %s decodes into no inline struct", decoder)
  }

  tag := func(field *ast.Field) string {
    if field.Tag == nil {
      return ""
    }
    name, _, _ := strings.Cut(reflect.StructTag(strings.Trim(field.Tag.Value, "`")).Get("json"), ",")
    return strings.TrimPrefix(name, "-")
  }
  var members func(body *ast.StructType) []string
  members = func(body *ast.StructType) []string {
    found := []string{}
    for _, field := range body.Fields.List {
      if name, ok := field.Type.(*ast.Ident); ok && len(field.Names) == 0 && structs[name.Name] != nil {
        found = append(found, members(structs[name.Name])...)
      } else if name := tag(field); name != "" {
        found = append(found, name)
      } else if len(field.Names) == 0 || field.Tag == nil {
        t.Errorf("a field of the decoder has no member name: %v", field.Names)
      }
    }
    return found
  }
  read := members(decoded)
  nested := []string{}
  for _, body := range structs {
    for _, field := range body.Fields.List {
      if name := tag(field); name != "" && !slices.Contains(read, name) {
        nested = append(nested, name)
      }
    }
  }
  for _, list := range []struct {
    name           string
    actual, wanted []string
  }{{"read", read, recorded.Read}, {"nested", nested, recorded.Nested}} {
    slices.Sort(list.actual)
    slices.Sort(list.wanted)
    if !slices.Equal(list.actual, list.wanted) {
      t.Errorf("%s members %v, want %v", list.name, list.actual, list.wanted)
    }
  }
}
