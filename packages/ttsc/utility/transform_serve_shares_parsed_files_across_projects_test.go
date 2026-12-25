package utility

import (
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// TestTransformServeSharesParsedFilesAcrossProjects verifies that one resident
// transform host serves several projects, each in its own working directory
// and with its own kept Program, while their Programs share parsed files.
//
// unplugin and Metro route each workspace package to its own tsconfig, and the
// launcher started one transform host per project, so every host parsed the
// sources the packages share (samchon/ttsc#2087). A host that serves them all
// must still answer each project as a one-shot run started there would.
//
//  1. Answer relative requests for siblings alpha and beta from one host.
//     On POSIX, follow a symlink and detect a changed directory target.
//     Require one-shot answers, the requested cwd and shared parse trees.
//     Only beta's two own sources need parsing after alpha (#2186).
//  2. Edit beta and answer it again; require it to keep its own Program's
//     unchanged files and alpha's kept Program to stay.
//  3. Require a missing directory to preserve both Programs, then omit cwd
//     and require the host to use its startup directory again.
//  4. Release alpha with a request without arguments; require an empty
//     success and alpha's Program closed while beta's stays.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler answers each project's generation; status and envelope are compared with a one-shot run, the working directory with os.Getwd, and sharing through the kept Programs' SourceFile pointers.
// @evidence contracts/testing.md#independent-expectations The one-shot command over each project is the oracle, and the expected directories and shared files are the fixture's own paths.
// @evidence contracts/testing.md#distinguishing-cases The first two projects share, an edit retains the other Program, a missing directory fails without retiring either Program, and release drops one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects; the one-shot oracle runs in this process, and t.Chdir restores the working directory the handler changes.
func TestTransformServeSharesParsedFilesAcrossProjects(t *testing.T) {
  root := t.TempDir()
  libraryfixture.ParseOwn(t, root)
  t.Chdir(root)
  start, err := os.Getwd()
  if err != nil {
    t.Fatal(err)
  }
  write := func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, name)
    writeCheckServeFile(t, file, text)
    return file
  }
  config := `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`
  write("alpha/tsconfig.json", config)
  alphaSource := write("alpha/src/index.ts", "export const alpha = 1;\n")
  write("beta/tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"..","outDir":"dist"},"include":["src"]}`)
  betaSource := write("beta/src/index.ts", "import { alpha } from \"../../alpha/src/index\";\nexport const beta = alpha;\n")
  betaOther := write("beta/src/other.ts", "export const other = 1;\n")
  alpha, beta := filepath.Join(root, "alpha"), filepath.Join(root, "beta")
  state := &transformServeState{
    committed: make(map[string]*driver.Program),
    directory: start,
    current:   start,
  }
  defer state.close()

  answer := func(label string, request transformServeRequest) transformServeAnswer {
    t.Helper()
    request.Nonce = "n-" + label
    response, _ := askTransformServe(t, state, request)
    return response
  }
  generation := func(label, project, cwd string, changed ...string) int {
    t.Helper()
    request := transformServeRequest{
      Args:    []string{"--cwd", project, "--tsconfig", "tsconfig.json"},
      Project: project,
      Cwd:     cwd,
    }
    if len(changed) != 0 {
      request.ProgramGeneration = state.sessions[project].id
      request.Complete, request.Changed = true, changed
    }
    response := answer(label, request)
    if len(changed) != 0 && response.Telemetry.ProgramUpdates != 1 {
      t.Fatalf("%s did not advance the resident Program: %+v", label, response.Telemetry)
    }
    oneShot := transformServeOracle(t, project, nil)
    if oneShot.Status != 0 || response.Status != oneShot.Status || response.Stdout != oneShot.Stdout {
      t.Fatalf("%s: resident %d %q, one-shot %d %q", label, response.Status, response.Stdout, oneShot.Status, oneShot.Stdout)
    }
    directory, err := os.Getwd()
    if err != nil {
      t.Fatal(err)
    }
    expected := project
    if cwd == "" {
      expected = start
    }
    if same, err := sameDirectory(directory, expected); err != nil || !same {
      t.Fatalf("%s: the generation ran in %s, not %s", label, directory, expected)
    }
    return response.Telemetry.ParsedFiles
  }
  kept := func(project, name string) any {
    t.Helper()
    prog := state.committed[project]
    if prog == nil {
      t.Fatalf("the host kept no Program for %s", project)
    }
    want := filepath.ToSlash(name)
    for _, file := range prog.TSProgram.SourceFiles() {
      if strings.EqualFold(string(file.FileName()), want) {
        return file
      }
    }
    t.Fatalf("the Program of %s lacks %s", project, name)
    return nil
  }
  library := func(project string) any {
    t.Helper()
    for _, file := range state.committed[project].TSProgram.SourceFiles() {
      if strings.Contains(filepath.Base(string(file.FileName())), "lib.") && strings.HasSuffix(string(file.FileName()), ".d.ts") {
        return file
      }
    }
    t.Fatalf("the Program of %s has no default library", project)
    return nil
  }

  betaCwd := "beta"
  if runtime.GOOS != "windows" {
    // The parent of links/to-alpha is links lexically, but its target is a
    // sibling of beta. Native directory resolution must follow the link.
    links := filepath.Join(root, "links")
    if err := os.Mkdir(links, 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink(alpha, filepath.Join(links, "to-alpha")); err != nil {
      t.Fatal(err)
    }
    betaCwd = strings.Join([]string{"links", "to-alpha", "..", "beta"}, string(os.PathSeparator))
  }
  generation("alpha", alpha, "alpha")
  if got := generation("beta", beta, betaCwd); got != 2 {
    t.Errorf("beta parsed %d files, want its two new sources", got)
  }
  if kept(beta, alphaSource) != kept(alpha, alphaSource) {
    t.Fatal("beta parsed alpha's source again")
  }
  if library(beta) != library(alpha) {
    t.Fatal("beta parsed the default library again")
  }

  if runtime.GOOS != "windows" {
    pivot := filepath.Join(root, "pivot")
    if err := os.Symlink(alpha, pivot); err != nil {
      t.Fatal(err)
    }
    generation("first directory target", alpha, "pivot")
    if err := os.Remove(pivot); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink(beta, pivot); err != nil {
      t.Fatal(err)
    }
    generation("new directory target", beta, "pivot")
    // Re-enter by the absolute path the certified updates below will use.
    generation("absolute beta", beta, beta)
  }

  alphaProgram, other := state.committed[alpha], kept(beta, betaOther)
  write("beta/src/index.ts", "import { alpha } from \"../../alpha/src/index\";\nexport const beta = alpha + 1;\n")
  if got := generation("beta edit", beta, beta, betaSource); got != 1 {
    t.Errorf("edit parsed %d files, want one", got)
  }
  if got := generation("unchanged save", beta, beta, betaSource); got != 0 {
    t.Errorf("unchanged save parsed %d files", got)
  }
  if kept(beta, betaOther) != other || state.committed[alpha] != alphaProgram {
    t.Fatal("a generation of beta disturbed an unchanged file or alpha's Program")
  }

  betaProgram := state.committed[beta]
  missing := filepath.Join(root, "missing")
  failure := answer("missing", transformServeRequest{Args: []string{}, Project: missing, Cwd: missing})
  if failure.Status != 2 || failure.Stdout != "" || state.committed[alpha] != alphaProgram || state.committed[beta] != betaProgram {
    t.Fatalf("missing directory disturbed a project: %#v", failure)
  }
  if got := generation("startup directory", beta, ""); got != 0 {
    t.Errorf("unchanged project parsed %d files", got)
  }

  released := answer("release", transformServeRequest{Release: []string{alpha}})
  if released.Status != 0 || released.Stdout != "" {
    t.Fatalf("release answered %d %q", released.Status, released.Stdout)
  }
  if _, ok := state.committed[alpha]; ok || state.committed[beta] == nil {
    t.Fatal("release did not drop exactly alpha's Program")
  }
}

// sameDirectory reports whether two paths name one directory.
func sameDirectory(left, right string) (bool, error) {
  leftInfo, err := os.Stat(left)
  if err != nil {
    return false, err
  }
  rightInfo, err := os.Stat(right)
  if err != nil {
    return false, err
  }
  return os.SameFile(leftInfo, rightInfo), nil
}
