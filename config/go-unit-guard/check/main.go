// Command check refuses in the source of Go packages what the guard of the unit
// tests cannot see while they run:
//
//   - A test that replaces a package variable. The tests of a package share one
//     process, so it changes what another test finds, and no test that does it can
//     run beside others.
//   - A function of the system that the guard does not know. A test that calls it
//     would pass the guard by.
//
// The arguments are those of `go list`. The types decide, so a local variable
// that has the name of a package variable is no mistake.
//
// The types of an import come from Go's export data, which the build of the tests
// left in its cache. That build compiles a package without its tests only for
// another one that imports it. So the check asks for no export data but those.
package main

import (
  "encoding/json"
  "errors"
  "fmt"
  "go/ast"
  "go/constant"
  "go/importer"
  "go/parser"
  "go/token"
  "go/types"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "slices"
  "strconv"
  "strings"
  "sync"
)

// functions holds the functions of the system that a package may name. The
// guard knows the ones on the first line of a list. The others start no program,
// change no file by its name, reach no other machine and wait for no real time.
var functions = map[string][]string{
  "golang.org/x/sys/unix": strings.Fields(`
    Kevent Mkfifo Open Poll
    Close CloseOnExec FcntlInt InotifyAddWatch InotifyInit1 InotifyRmWatch Kqueue
    Lstat NsecToTimespec PidfdOpen Pipe2 Prctl Read SetKevent SignalName Stat Wait4
    Waitid Write`),
  "golang.org/x/sys/windows": strings.Fields(`
    CreateFile CreateProcess GetQueuedCompletionStatus NtCreateFile
    SetFileInformationByHandle SetNamedSecurityInfo WaitForSingleObject
    AdjustTokenPrivileges AssignProcessToJobObject CancelIoEx CloseHandle
    CreateIoCompletionPort CreateJobObject CurrentProcess DeviceIoControl
    DuplicateHandle EscapeArg GetDriveType GetExitCodeProcess GetFileAttributes
    GetFileInformationByHandle GetFileInformationByHandleEx
    GetFinalPathNameByHandle GetProcessId GetProcessTimes GetShortPathName
    LockFileEx LookupPrivilegeValue NewLazySystemDLL NewNTUnicodeString
    NewProcThreadAttributeList NsecToFiletime OpenProcess OpenProcessToken
    PostQueuedCompletionStatus QueryInformationJobObject ReadDirectoryChanges
    ResumeThread SecurityDescriptorFromString SetFileTime SetInformationJobObject
    TerminateJobObject UTF16FromString UTF16PtrFromString UTF16ToString`),
  "syscall": strings.Fields(`
    FindClose FindFirstFile Flock GetShortPathName Kill Pathconf
    UTF16PtrFromString UTF16ToString`),
}

// procedures holds the functions of a Windows library that a package may load by
// name. They only read.
var procedures = []string{
  "IsProcessInJob", "NtQueryDirectoryFile", "NtQueryVolumeInformationFile", "OpenJobObjectW",
}

// listing is what `go list` tells about a package.
type listing struct {
  ImportPath string
  ForTest    string
  Dir        string
  DepOnly    bool
  GoFiles    []string
  Imports    []string
  ImportMap  map[string]string
  Module     *struct{ GoVersion string }
}

func main() {
  refusals, err := run(os.Args[1:])
  if err != nil {
    fmt.Fprintln(os.Stderr, err)
    os.Exit(1)
  }
  for _, refusal := range refusals {
    fmt.Fprintln(os.Stderr, refusal)
  }
  if len(refusals) != 0 {
    os.Exit(1)
  }
}

// run checks the named packages with their tests and returns every refusal once.
func run(arguments []string) ([]string, error) {
  output, err := list(append([]string{
    "-test", "-deps", "-json=ImportPath,ForTest,Dir,DepOnly,GoFiles,Imports,ImportMap,Module",
  }, arguments...))
  if err != nil {
    return nil, err
  }
  packages, tested := map[string]listing{}, map[string]bool{}
  // A group is a package with its tests, or one without any.
  groups := map[string][]listing{}
  for decoder := json.NewDecoder(strings.NewReader(output)); ; {
    var found listing
    if err := decoder.Decode(&found); errors.Is(err, io.EOF) {
      break
    } else if err != nil {
      return nil, fmt.Errorf("go list: %w", err)
    }
    packages[found.ImportPath] = found
    // Go generates the program that runs the tests of a package.
    if found.DepOnly || strings.HasSuffix(found.ImportPath, ".test") {
      continue
    }
    group := found.ImportPath
    if found.ForTest != "" {
      group = found.ForTest
    }
    groups[group] = append(groups[group], found)
    if found.ImportPath == found.ForTest+" ["+found.ForTest+".test]" {
      tested[found.ForTest] = true
    }
  }
  imported := map[string]bool{}
  var gather func(found listing)
  gather = func(found listing) {
    for _, path := range found.Imports {
      if path == "unsafe" || path == "C" || imported[path] {
        continue
      }
      imported[path] = true
      if packages[path].ForTest != "" {
        gather(packages[path])
      }
    }
  }
  var work [][]listing
  for name, group := range groups {
    // A package with its tests holds all files of the package.
    if tested[name] {
      group = slices.DeleteFunc(group, func(found listing) bool { return found.ForTest == "" })
    }
    for _, found := range group {
      gather(found)
    }
    work = append(work, group)
  }
  request := []string{"-export", "-f", "{{.ImportPath}}\t{{.Export}}"}
  for _, argument := range arguments {
    if strings.HasPrefix(argument, "-") {
      request = append(request, argument)
    }
  }
  var compiled []string
  for path := range imported {
    if packages[path].ForTest == "" {
      compiled = append(compiled, path)
    }
  }
  exports := map[string]string{}
  // Windows limits the length of a command.
  for paths := range slices.Chunk(compiled, 200) {
    output, err := list(slices.Concat(request, paths))
    if err != nil {
      return nil, err
    }
    for line := range strings.Lines(output) {
      path, export, _ := strings.Cut(strings.TrimSpace(line), "\t")
      exports[path] = export
    }
  }
  files := token.NewFileSet()
  refusals, failures := make([][]string, len(work)), make([]error, len(work))
  busy := make(chan struct{}, runtime.GOMAXPROCS(0))
  var wait sync.WaitGroup
  for index, group := range work {
    wait.Go(func() {
      busy <- struct{}{}
      defer func() { <-busy }()
      refusals[index], failures[index] = check(files, group, packages, exports)
    })
  }
  wait.Wait()
  all := slices.Concat(refusals...)
  slices.Sort(all)
  return slices.Compact(all), errors.Join(failures...)
}

func list(arguments []string) (string, error) {
  command := exec.Command("go", append([]string{"list"}, arguments...)...)
  command.Stderr = os.Stderr
  output, err := command.Output()
  if err != nil {
    return "", fmt.Errorf("go list: %w", err)
  }
  return string(output), nil
}

// checked holds the types of one package and what was found in it.
type checked struct {
  files *token.FileSet
  types *types.Info
  // tests holds the names of the files that only tests use.
  tests map[string]bool
  // shares names the variables whose value may lead to the memory of a package
  // variable, because it was copied from one.
  shares   map[*types.Var]bool
  refusals []string
}

// check returns the refusals of a package and its tests.
func check(files *token.FileSet, group []listing, packages map[string]listing, exports map[string]string) ([]string, error) {
  named := map[string]bool{}
  for _, found := range group {
    named[found.ImportPath] = true
  }
  var refusals []string
  compiled := importer.ForCompiler(files, "gc", func(path string) (io.ReadCloser, error) {
    if exports[path] == "" {
      return nil, fmt.Errorf("no export data for %s", path)
    }
    return os.Open(exports[path])
  })
  // Go builds a package again for the tests of a package that it imports, and
  // `go list` names both builds. The types of such a build come from its source.
  sources := map[string]*types.Package{}
  var load func(found listing) (*types.Package, error)
  load = func(found listing) (*types.Package, error) {
    if loaded := sources[found.ImportPath]; loaded != nil {
      return loaded, nil
    }
    refused, loaded, err := inspect(files, found, named[found.ImportPath], importing(func(path string) (*types.Package, error) {
      if mapped, exists := found.ImportMap[path]; exists {
        path = mapped
      }
      if packages[path].ForTest != "" {
        return load(packages[path])
      }
      return compiled.Import(path)
    }))
    if err != nil {
      return nil, err
    }
    sources[found.ImportPath] = loaded
    refusals = append(refusals, refused...)
    return loaded, nil
  }
  for _, found := range group {
    if _, err := load(found); err != nil {
      return nil, err
    }
  }
  return refusals, nil
}

// importing is a types.Importer.
type importing func(path string) (*types.Package, error)

func (f importing) Import(path string) (*types.Package, error) { return f(path) }

// inspect gives the types of one package, and its refusals if it is a named one.
func inspect(files *token.FileSet, found listing, named bool, imports types.Importer) ([]string, *types.Package, error) {
  c := &checked{
    files: files,
    types: &types.Info{
      Defs:       map[*ast.Ident]types.Object{},
      Uses:       map[*ast.Ident]types.Object{},
      Types:      map[ast.Expr]types.TypeAndValue{},
      Selections: map[*ast.SelectorExpr]*types.Selection{},
    },
    tests:  map[string]bool{},
    shares: map[*types.Var]bool{},
  }
  var sources []*ast.File
  for _, name := range found.GoFiles {
    if !filepath.IsAbs(name) {
      name = filepath.Join(found.Dir, name)
    }
    source, err := parser.ParseFile(files, name, nil, parser.ParseComments|parser.SkipObjectResolution)
    if err != nil {
      return nil, nil, err
    }
    sources = append(sources, source)
    // A package of test helpers names package testing in files of any name.
    c.tests[name] = strings.HasSuffix(name, "_test.go") || slices.ContainsFunc(source.Imports, func(imported *ast.ImportSpec) bool {
      return imported.Path.Value == `"testing"`
    })
  }
  configuration := types.Config{
    Importer: imports,
    Sizes:    types.SizesFor("gc", runtime.GOARCH),
  }
  if found.Module != nil && found.Module.GoVersion != "" {
    configuration.GoVersion = "go" + found.Module.GoVersion
  }
  // The name of a build for a test is the path, a space and the test.
  path, _, _ := strings.Cut(found.ImportPath, " ")
  loaded, err := configuration.Check(path, files, sources, c.types)
  if err != nil {
    return nil, nil, fmt.Errorf("%s: %w", found.ImportPath, err)
  }
  if !named {
    return nil, loaded, nil
  }
  var tests []*ast.File
  for _, source := range sources {
    test := c.tests[files.Position(source.Package).Filename]
    if test {
      tests = append(tests, source)
    }
    c.system(source, test)
  }
  c.share(tests)
  for _, source := range tests {
    c.writes(source)
  }
  return c.refusals, loaded, nil
}

func (c *checked) refuse(place token.Pos, format string, values ...any) {
  position := c.files.Position(place)
  c.refusals = append(c.refusals, fmt.Sprintf("%s:%d:%d: %s", position.Filename, position.Line, position.Column, fmt.Sprintf(format, values...)))
}

// system refuses the functions of the system that the guard does not know.
func (c *checked) system(source *ast.File, test bool) {
  native := func(path string) bool {
    return path == "syscall" || strings.HasPrefix(path, "golang.org/x/sys/")
  }
  ast.Inspect(source, func(node ast.Node) bool {
    switch node := node.(type) {
    case *ast.Ident:
      function, _ := c.types.Uses[node].(*types.Func)
      if function == nil || function.Pkg() == nil || !native(function.Pkg().Path()) || function.Signature().Recv() != nil {
        break
      }
      if path := function.Pkg().Path(); !slices.Contains(functions[path], function.Name()) {
        c.refuse(node.Pos(), "%s.%s is unknown to the guard of the unit tests. Guard it in config/go-unit-guard.mjs if it starts a program, changes a file by its name, reaches another machine or waits for real time. Then name it in config/go-unit-guard/check/main.go.", path, function.Name())
      }
    case *ast.SelectorExpr:
      // A library gives its functions by name, and by number without one.
      selection := c.types.Selections[node]
      if selection == nil || selection.Obj().Pkg() == nil || !native(selection.Obj().Pkg().Path()) {
        break
      }
      if name := selection.Obj().Name(); strings.Contains(name, "Proc") && strings.HasSuffix(name, "ByOrdinal") {
        c.refuse(node.Pos(), "%s loads a function without its name, so the guard of the unit tests cannot know it.", name)
      }
    case *ast.CallExpr:
      selector, _ := ast.Unparen(node.Fun).(*ast.SelectorExpr)
      if selector == nil || len(node.Args) != 1 {
        break
      }
      selection := c.types.Selections[selector]
      if selection == nil || selection.Obj().Pkg() == nil || !native(selection.Obj().Pkg().Path()) ||
        !slices.Contains([]string{"NewProc", "FindProc", "MustFindProc"}, selection.Obj().Name()) {
        break
      }
      name := "a function whose name is no constant"
      if value := c.types.Types[node.Args[0]].Value; value != nil && value.Kind() == constant.String {
        name = constant.StringVal(value)
      }
      if !slices.Contains(procedures, name) {
        c.refuse(node.Pos(), "The unit tests' guard cannot see %s of a library. Use the function of golang.org/x/sys/windows, or name one that only reads in config/go-unit-guard/check/main.go.", name)
      }
    }
    return true
  })
  // A linkname gives a function or a variable another name, which hides both
  // from the types.
  variables := map[string]bool{}
  for _, declaration := range source.Decls {
    if group, _ := declaration.(*ast.GenDecl); group != nil && group.Tok == token.VAR {
      for _, specification := range group.Specs {
        for _, name := range specification.(*ast.ValueSpec).Names {
          variables[name.Name] = true
        }
      }
    }
  }
  for _, group := range source.Comments {
    for _, comment := range group.List {
      words := strings.Fields(comment.Text)
      if len(words) != 3 || words[0] != "//go:linkname" {
        continue
      }
      target := words[2]
      folder := strings.LastIndex(target, "/") + 1
      path := target[:folder]
      if name, _, found := strings.Cut(target[folder:], "."); found {
        path += name
      }
      if first, _, _ := strings.Cut(path, "/"); !strings.Contains(first, ".") || native(path) {
        c.refuse(comment.Pos(), "%s passes the guard of the unit tests by. Call the exported function.", target)
      } else if test && variables[words[1]] {
        c.refuse(comment.Pos(), "%s is a variable of another package. Only its own package may change it.", target)
      }
    }
  }
}

// follow walks from an expression to the variable that holds its value. through
// tells that the value lies behind a pointer, a map or a slice of that variable,
// where every copy of the variable leads as well.
func (c *checked) follow(expression ast.Expr) (variable *types.Var, through bool) {
  for {
    switch node := expression.(type) {
    case *ast.Ident:
      variable, _ = c.types.ObjectOf(node).(*types.Var)
      return variable, through
    case *ast.ParenExpr:
      expression = node.X
    case *ast.StarExpr:
      expression, through = node.X, true
    case *ast.TypeAssertExpr:
      expression = node.X
    case *ast.SliceExpr:
      expression = node.X
    case *ast.UnaryExpr:
      if node.Op != token.AND {
        return nil, false
      }
      expression = node.X
    case *ast.IndexExpr:
      if _, array := types.Unalias(c.types.TypeOf(node.X)).Underlying().(*types.Array); !array {
        through = true
      }
      expression = node.X
    case *ast.CallExpr:
      if !c.types.Types[node.Fun].IsType() || len(node.Args) != 1 {
        return nil, false
      }
      expression = node.Args[0]
    case *ast.SelectorExpr:
      selection := c.types.Selections[node]
      if selection == nil {
        variable, _ = c.types.ObjectOf(node.Sel).(*types.Var)
        return variable, through
      }
      if selection.Kind() != types.FieldVal {
        return nil, false
      }
      through = through || selection.Indirect()
      expression = node.X
    default:
      return nil, false
    }
  }
}

// owned reports a package variable that no test file declares.
func (c *checked) owned(variable *types.Var) bool {
  if variable == nil || variable.Pkg() == nil || variable.Pkg().Scope().Lookup(variable.Name()) != variable {
    return false
  }
  name := c.files.Position(variable.Pos()).Filename
  return !c.tests[name] && !strings.HasSuffix(name, "_test.go")
}

// share finds the variables of the tests that hold a copy of what a package
// variable holds. A copy can go through further variables and into the
// parameters of the functions that the tests declare.
func (c *checked) share(tests []*ast.File) {
  type copied struct{ target, origin *types.Var }
  var copies []copied
  add := func(target *types.Var, value ast.Expr) {
    if origin, _ := c.follow(value); target != nil && origin != nil {
      copies = append(copies, copied{target, origin})
    }
  }
  named := func(expression ast.Expr) *types.Var {
    name, _ := expression.(*ast.Ident)
    if name == nil {
      return nil
    }
    variable, _ := c.types.ObjectOf(name).(*types.Var)
    return variable
  }
  for _, source := range tests {
    ast.Inspect(source, func(node ast.Node) bool {
      switch node := node.(type) {
      case *ast.AssignStmt:
        for index, value := range node.Rhs {
          add(named(node.Lhs[index]), value)
        }
      case *ast.ValueSpec:
        for index, value := range node.Values {
          add(named(node.Names[index]), value)
        }
      case *ast.RangeStmt:
        add(named(node.Key), node.X)
        add(named(node.Value), node.X)
      case *ast.CallExpr:
        signature, _ := c.types.TypeOf(node.Fun).(*types.Signature)
        name, _ := ast.Unparen(node.Fun).(*ast.Ident)
        if signature == nil || name == nil {
          break
        }
        // The signature of a declared function holds the parameters of its body.
        if function, _ := c.types.Uses[name].(*types.Func); function != nil {
          signature = function.Signature()
        }
        for index, value := range node.Args {
          if index < signature.Params().Len() {
            add(signature.Params().At(index), value)
          }
        }
      }
      return true
    })
  }
  for grown := true; grown; {
    grown = false
    for _, one := range copies {
      if !c.shares[one.target] && !c.owned(one.target) && (c.shares[one.origin] || c.owned(one.origin)) {
        c.shares[one.target], grown = true, true
      }
    }
  }
}

// writes refuses every statement of a test file that changes a package variable
// or what it leads to.
func (c *checked) writes(source *ast.File) {
  write := func(target ast.Expr, inside bool) {
    variable, through := c.follow(target)
    if c.owned(variable) || (through || inside) && c.shares[variable] {
      c.refuse(target.Pos(), "A test changes %s, which belongs to the whole process. Give the code under test a value of its own.", c.named(variable))
    }
  }
  // An address of a variable is compared, or it lets other code write.
  compared := map[ast.Expr]bool{}
  ast.Inspect(source, func(node ast.Node) bool {
    switch node := node.(type) {
    case *ast.AssignStmt:
      for _, target := range node.Lhs {
        write(target, false)
      }
    case *ast.IncDecStmt:
      write(node.X, false)
    case *ast.RangeStmt:
      if node.Tok == token.ASSIGN {
        for _, target := range []ast.Expr{node.Key, node.Value} {
          if target != nil {
            write(target, false)
          }
        }
      }
    case *ast.BinaryExpr:
      if node.Op == token.EQL || node.Op == token.NEQ {
        compared[ast.Unparen(node.X)], compared[ast.Unparen(node.Y)] = true, true
      }
    case *ast.UnaryExpr:
      if variable, _ := c.follow(node); node.Op == token.AND && !compared[node] && c.owned(variable) {
        c.refuse(node.Pos(), "A test takes the address of %s, which belongs to the whole process, and can change it. Give the code under test a value of its own.", c.named(variable))
      }
    case *ast.CallExpr:
      switch function := ast.Unparen(node.Fun).(type) {
      case *ast.Ident:
        if builtin, _ := c.types.Uses[function].(*types.Builtin); builtin != nil && slices.Contains([]string{"append", "clear", "copy", "delete"}, builtin.Name()) {
          write(node.Args[0], true)
        }
      case *ast.SelectorExpr:
        if selection := c.types.Selections[function]; selection != nil && stores(selection) {
          write(function.X, selection.Indirect())
        }
      }
    }
    return true
  })
}

// stores reports the methods that replace the value of a variable as an
// assignment does.
func stores(selection *types.Selection) bool {
  method, _ := selection.Obj().(*types.Func)
  if method == nil || method.Pkg() == nil {
    return false
  }
  if method.Pkg().Path() == "sync/atomic" {
    return method.Name() != "Load"
  }
  return method.FullName() != "(*sync.Map).Load" && method.FullName() != "(*sync.Map).Range" &&
    strings.HasPrefix(method.FullName(), "(*sync.Map).")
}

// named writes a variable for a message, with its package if it has one.
func (c *checked) named(variable *types.Var) string {
  if c.owned(variable) {
    return variable.Pkg().Name() + "." + variable.Name()
  }
  return "what a package variable holds through " + strconv.Quote(variable.Name())
}
