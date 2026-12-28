package compiler_test

import (
  "context"
  "encoding/json"
  "fmt"
  "io/fs"
  "maps"
  "path"
  "regexp"
  "slices"
  "strings"
  "sync"
  "testing"
  "time"

  "github.com/microsoft/TypeScript/tsc/internal/execute"
  "github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
)

// residentLibrary declares the global types a checker requires. The default
// libraries would be nearly all that each of the many compiles of these cases
// parses.
const residentLibrary = `interface Array<T> { length: number; [index: number]: T }
interface Boolean {}
interface Function {}
interface CallableFunction extends Function {}
interface NewableFunction extends Function {}
interface IArguments {}
interface Number {}
interface Object {}
interface RegExp {}
interface String {}
`

// residentSources are the files the histories edit, with the texts each can
// hold. The first text is what the project starts with, and an empty one leaves
// the file out.
var residentSources = map[string][]string{
  "src/value.ts": {
    "export const value: number = 1;\n",
    "export const value: number = 2;\n",
    "export const value: string = \"a\";\n",
    "export const value: number = ;\n",
  },
  "src/reader.ts": {
    "import { value } from \"./value\";\nexport const read: number = value;\n",
    "import { value } from \"./value\";\nimport { other } from \"./other\";\nexport const read: number = value + other;\n",
    "export const read = 1;\n",
  },
  "src/other.ts": {
    "export const other = 1;\n",
    "// Moved.\n\nexport const other = 1;\n",
    "export const other: number = \"other\";\n",
    // Its declaration cannot be written, which only the declaration stage tells.
    "export const other = 1;\nexport const hidden = class { private field = 1; };\n",
  },
  "src/barrel.ts": {
    "export * from \"./value\";\n",
    "export * from \"./other\";\n",
  },
  "src/added.ts": {
    "",
    "import { value } from \"./barrel\";\nexport const added: number = value;\n",
  },
  "src/globals.d.ts": {
    "declare const shared: number;\n",
    "declare const shared: string;\n",
  },
  "src/uses.ts": {
    "export const uses: number = shared;\n",
  },
}

// residentProject is one resident compile, and the disk it shares with nobody
// but the test.
type residentProject struct {
  t       *testing.T
  disk    *residentDisk
  options ResidentCompilationOptions
  host    *ResidentCompilation
  // members are the Program's files as the last load named them.
  members []string
  // forgets compares with a tsc process that finds no build information.
  forgets bool
}

func newResidentProject(t *testing.T, args []string) *residentProject {
  t.Helper()
  disk := &residentDisk{files: map[string]residentFile{}}
  disk.write("/project/src/library.d.ts", residentLibrary)
  options := ResidentCompilationOptions{
    Args:             append([]string{"-p", "/project/tsconfig.json"}, args...),
    CurrentDirectory: "/project",
    LibraryDirectory: "/compiler",
    FS:               disk,
    Start:            command.Start,
  }
  return &residentProject{t: t, disk: disk, options: options, host: NewResidentCompilation(options)}
}

// openResidentProject is a project of a value, its reader and an unrelated
// source.
func openResidentProject(t *testing.T, args []string, options string) *residentProject {
  t.Helper()
  project := newResidentProject(t, args)
  project.configure(options)
  for _, name := range []string{"src/value.ts", "src/reader.ts", "src/other.ts"} {
    project.edit(name, 0)
  }
  return project
}

// program is the Program the resident compile holds.
func (p *residentProject) program() *Program {
  held, _, _ := HeldProgram(p.host)
  return held
}

// configure writes the config and returns its path.
func (p *residentProject) configure(options string) string {
  const file = "/project/tsconfig.json"
  if !strings.Contains(options, `"declaration"`) {
    options += `,"declaration":true`
  }
  p.disk.write(file, fmt.Sprintf(`{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist",%s},"include":["src"]}`, options))
  return file
}

// buildInformation names the build information the project keeps.
func (p *residentProject) buildInformation() string {
  p.t.Helper()
  for name := range p.disk.files {
    if strings.HasSuffix(name, ".tsbuildinfo") {
      return name
    }
  }
  p.t.Fatalf("no build information in %v", slices.Sorted(maps.Keys(p.disk.files)))
  return ""
}

// edit gives one source a variant, or removes it, and returns its path.
func (p *residentProject) edit(name string, variant int) string {
  file := "/project/" + name
  if variant < 0 || residentSources[name][variant] == "" {
    delete(p.disk.files, file)
  } else {
    p.disk.write(file, residentSources[name][variant])
  }
  return file
}

// tsc runs upstream's command on disk.
func (p *residentProject) tsc(disk *residentDisk, args []string) (int, string) {
  system := command.Start(&p.options, disk).(tsc.System)
  result := execute.CommandLine(context.Background(), system, args, nil)
  return int(result.Status), system.Writer().(fmt.Stringer).String()
}

// compile answers change and requires what a new process does with the disk as
// it was before.
func (p *residentProject) compile(name string, change ResidentChange) ResidentCompilationResult {
  p.t.Helper()
  copied := func() *residentDisk {
    return &residentDisk{files: maps.Clone(p.disk.files), refused: p.disk.refused, clock: p.disk.clock, folds: p.disk.folds, repeats: p.disk.repeats, links: p.disk.links}
  }
  _, listing := p.tsc(copied(), append(slices.Clone(p.options.Args), "--listFilesOnly", "--pretty", "false"))
  disk, full := copied(), copied()
  status, output := p.tsc(disk, p.options.Args)
  p.disk.asked = nil
  result := p.host.Compile(change)
  if p.forgets || result.Status != status || result.Output != output {
    // tsc may have repeated what its build information holds although the edit
    // outdated it. A build that finds none decides.
    maps.DeleteFunc(full.files, func(name string, _ residentFile) bool {
      return strings.HasSuffix(name, ".tsbuildinfo")
    })
    status, output = p.tsc(full, p.options.Args)
    // That build writes every declaration, so the last of them counts as the
    // last that changed. A resident compile that starts over records the same
    // one. Otherwise only the build that knew the former ones can say it.
    for name, file := range full.files {
      if !p.forgets && strings.HasSuffix(name, ".tsbuildinfo") {
        file.text = latestDeclaration.ReplaceAllLiteralString(file.text, latestDeclaration.FindString(disk.files[name].text))
        full.files[name] = file
      }
    }
    disk = full
  }
  if result.Declined || result.Status != status || result.Output != output {
    p.t.Fatalf("%s: declined=%v status=%d output=%q\ntsc status=%d output=%q", name, result.Declined, result.Status, result.Output, status, output)
  }
  var listed []string
  for line := range strings.Lines(listing) {
    if strings.HasPrefix(line, "/") {
      listed = append(listed, strings.TrimSpace(line))
    }
  }
  if result.Loaded {
    p.members = result.ProgramFiles
  } else if result.ProgramFiles != nil {
    p.t.Errorf("%s: an update named the files again: %v", name, result.ProgramFiles)
  }
  if !slices.Equal(p.members, listed) {
    p.t.Errorf("%s: Program files %v, tsc lists %v", name, p.members, listed)
  }
  for _, file := range slices.Sorted(maps.Keys(disk.files)) {
    want := disk.files[file].text
    own, ok := p.disk.files[file]
    if ok && own.text == "" && len(p.disk.refused) != 0 && strings.HasSuffix(file, ".tsbuildinfo") {
      // ResidentCompilation says that it records nothing after a refusal.
      continue
    }
    if ok && strings.HasSuffix(file, ".tsbuildinfo") && own.text != want {
      own.text, want = withoutStatedDifferences(p.t, own.text, want)
    }
    if !ok || own.text != want {
      p.t.Errorf("%s: %s exists=%v\nresident=%q\ntsc=%q", name, file, ok, own.text, want)
    }
  }
  if len(p.disk.files) != len(disk.files) {
    p.t.Errorf("%s: the resident compile left other files than tsc", name)
  }
  return result
}

// latestDeclaration is where a composite project's build information names the
// declaration that changed last.
var latestDeclaration = regexp.MustCompile(`"latestChangedDtsFile":"[^"]*"`)

// withoutStatedDifferences takes out of both build informations what
// ResidentCompilation says it records otherwise than tsc: the signatures of
// files without a written declaration, the former ones among them, and, in a
// project that writes none, the results of files that tsc still has to check or
// whose diagnostics it keeps although they have to be found again. Everything
// else stays compared, above all a result that the resident compile claims
// against a diagnostic of tsc.
func withoutStatedDifferences(t *testing.T, own, tsc string) (string, string) {
  t.Helper()
  decode := func(text string) (document map[string]any, infos []any) {
    if err := json.Unmarshal([]byte(text), &document); err != nil {
      t.Fatalf("%v in %q", err, text)
    }
    infos, _ = document["fileInfos"].([]any)
    // A CommonJS module whose signature is its text hash is that hash alone.
    for index, info := range infos {
      if version, ok := info.(string); ok {
        infos[index] = map[string]any{"version": version, "impliedNodeFormat": 1.0}
      }
    }
    return document, infos
  }
  ours, ourInfos := decode(own)
  theirs, theirInfos := decode(tsc)
  options, _ := theirs["options"].(map[string]any)
  declares := options["declaration"] == true || options["composite"] == true
  // Files are numbered from 1 in both.
  refused := map[int]bool{}
  entries, _ := theirs["emitDiagnosticsPerFile"].([]any)
  for _, entry := range entries {
    if pair, ok := entry.([]any); ok {
      refused[int(pair[0].(float64))] = true
    }
  }
  for index := range min(len(ourInfos), len(theirInfos)) {
    if !declares || refused[index+1] {
      delete(ourInfos[index].(map[string]any), "signature")
      delete(theirInfos[index].(map[string]any), "signature")
    }
  }
  // A declaration that cannot be written keeps the signature of the former one,
  // which a build that finds no build information does not know.
  for _, document := range []map[string]any{ours, theirs} {
    const written = "emitSignatures"
    entries, _ := document[written].([]any)
    kept := slices.DeleteFunc(slices.Clone(entries), func(entry any) bool {
      if pair, ok := entry.([]any); ok {
        entry = pair[0]
      }
      file, _ := entry.(float64)
      return refused[int(file)]
    })
    if document[written] = kept; len(kept) == 0 {
      delete(document, written)
    }
  }
  if !declares {
    const results = "semanticDiagnosticsPerFile"
    // A file is listed by its number alone while it waits for a check, and with
    // its diagnostics after one that found some.
    list := func(document map[string]any) (entries []any, waits map[any]bool) {
      entries, _ = document[results].([]any)
      waits = map[any]bool{}
      for _, entry := range entries {
        if pair, ok := entry.([]any); ok {
          waits[pair[0]] = false
        } else {
          waits[entry] = true
        }
      }
      return entries, waits
    }
    ourEntries, ourWaits := list(ours)
    theirEntries, theirWaits := list(theirs)
    unproven := func(entry any) bool {
      if pair, ok := entry.([]any); ok {
        entry = pair[0]
      }
      waits, listed := theirWaits[entry]
      return listed && (waits || ourWaits[entry])
    }
    ours[results] = slices.DeleteFunc(slices.Clone(ourEntries), unproven)
    theirs[results] = slices.DeleteFunc(slices.Clone(theirEntries), unproven)
    for _, document := range []map[string]any{ours, theirs} {
      if len(document[results].([]any)) == 0 {
        delete(document, results)
      }
    }
  }
  encode := func(document map[string]any) string {
    text, err := json.Marshal(document)
    if err != nil {
      t.Fatal(err)
    }
    return string(text)
  }
  return encode(ours), encode(theirs)
}

// residentFile is one text with the time it was written.
type residentFile struct {
  text     string
  modified time.Time
}

// residentDisk is a case-sensitive disk of text files held in memory.
// Directories exist while a file or a link lies below them, and each write has a
// time of its own. The compiler reads and writes from several goroutines.
type residentDisk struct {
  mutex sync.RWMutex
  files map[string]residentFile
  // refused are the places that take no write.
  refused []string
  clock   int64
  // folds makes names equal that differ in letter case alone.
  folds bool
  // repeats makes Realpath follow links alone and keep the letter case it was
  // asked with, as macOS does. Otherwise it answers with the stored name.
  repeats bool
  // asked lists what the compiler did with the disk: read, ask, list, resolve or
  // write, each with the path.
  asked []string
  // overtaken holds the text a file gets right after it was read next.
  overtaken map[string]string
  // missing is a path that no question for a file or a directory finds, although
  // it is listed and read. It counts as the compiler spells it, so the same file
  // stays there under another name.
  missing string
  // links maps directories that are links to where they lead.
  links map[string]string
}

// follow returns name with the link it passes through followed.
func (d *residentDisk) follow(name string) string {
  for link, target := range d.links {
    if below, inside := strings.CutPrefix(name, link); inside && (below == "" || below[0] == '/') {
      return target + below
    }
  }
  return name
}

func (d *residentDisk) note(act, name string) {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  d.asked = append(d.asked, act+" "+name)
}

var _ innervfs.FS = (*residentDisk)(nil)

// spelling returns the name the disk holds file under, or file itself behind
// its link.
func (d *residentDisk) spelling(file string) string {
  file = d.follow(file)
  if _, ok := d.files[file]; !ok && d.folds {
    for held := range d.files {
      if strings.EqualFold(held, file) {
        return held
      }
    }
  }
  return file
}

func (d *residentDisk) find(file string) (residentFile, bool) {
  d.mutex.RLock()
  defer d.mutex.RUnlock()
  found, ok := d.files[d.spelling(file)]
  return found, ok
}

func (d *residentDisk) write(file, text string) {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  d.clock++
  d.files[d.spelling(file)] = residentFile{text: text, modified: time.Unix(d.clock, 0)}
}

func (d *residentDisk) CaseSensitivity() tspath.CaseSensitivity {
  if d.folds {
    return tspath.CaseInsensitive
  }
  return tspath.CaseSensitive
}

func (d *residentDisk) FileExists(file tspath.RootedFilePath) bool {
  d.note("ask", file.AsString())
  _, ok := d.find(file.AsString())
  return ok && file.AsString() != d.missing
}

func (d *residentDisk) ReadFile(file tspath.RootedFilePath) (string, bool) {
  d.note("read", file.AsString())
  found, ok := d.find(file.AsString())
  if text, moves := d.overtaken[file.AsString()]; moves {
    d.write(file.AsString(), text)
  }
  return found.text, ok
}

func (d *residentDisk) WriteFile(file tspath.RootedFilePath, text string) error {
  d.note("write", file.AsString())
  if slices.Contains(d.refused, file.AsString()) {
    return fs.ErrPermission
  }
  d.write(file.AsString(), text)
  return nil
}

func (d *residentDisk) AppendFile(file tspath.RootedFilePath, text string) error {
  found, _ := d.find(file.AsString())
  d.write(file.AsString(), found.text+text)
  return nil
}

func (d *residentDisk) Remove(name tspath.RootedPath) error {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  for file := range d.files {
    if file == name.AsString() || strings.HasPrefix(file, name.AsString()+"/") {
      delete(d.files, file)
    }
  }
  return nil
}

func (d *residentDisk) Chtimes(name tspath.RootedPath, _ time.Time, modified time.Time) error {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  found, ok := d.files[name.AsString()]
  if !ok {
    return fs.ErrNotExist
  }
  found.modified = modified
  d.files[name.AsString()] = found
  return nil
}

func (d *residentDisk) DirectoryExists(directory tspath.RootedDirectoryPath) bool {
  entries := d.GetAccessibleEntries(directory)
  return len(entries.Files)+len(entries.Directories) != 0 && directory.AsString() != d.missing
}

func (d *residentDisk) GetAccessibleEntries(directory tspath.RootedDirectoryPath) innervfs.Entries {
  d.note("list", directory.AsString())
  prefix := strings.TrimSuffix(d.follow(directory.AsString()), "/") + "/"
  var entries innervfs.Entries
  d.mutex.RLock()
  defer d.mutex.RUnlock()
  list := func(directory string) {
    if directory != "" && !slices.Contains(entries.Directories, directory) {
      entries.Directories = append(entries.Directories, directory)
    }
  }
  for file := range d.files {
    below, inside := strings.CutPrefix(file, prefix)
    if !inside {
      if !d.folds || len(file) <= len(prefix) || !strings.EqualFold(file[:len(prefix)], prefix) {
        continue
      }
      below = file[len(prefix):]
    }
    if child, _, nested := strings.Cut(below, "/"); nested {
      list(child)
    } else {
      entries.Files = append(entries.Files, below)
    }
  }
  for link := range d.links {
    if below, inside := strings.CutPrefix(link, prefix); inside {
      child, _, _ := strings.Cut(below, "/")
      list(child)
    }
  }
  slices.Sort(entries.Files)
  slices.Sort(entries.Directories)
  return entries
}

func (d *residentDisk) Stat(name tspath.RootedPath) innervfs.FileInfo {
  d.note("ask", name.AsString())
  if found, ok := d.find(name.AsString()); ok {
    return residentFileInfo{residentFile: found, name: path.Base(name.AsString())}
  }
  return nil
}

func (d *residentDisk) Realpath(name tspath.RootedPath) tspath.RootedPath {
  d.note("resolve", name.AsString())
  d.mutex.RLock()
  defer d.mutex.RUnlock()
  if d.repeats {
    return tspath.RootedPathFromAbsolute(d.follow(name.AsString()))
  }
  return tspath.RootedPathFromAbsolute(d.spelling(name.AsString()))
}

type residentFileInfo struct {
  residentFile
  name string
}

func (i residentFileInfo) Name() string       { return i.name }
func (i residentFileInfo) Size() int64        { return int64(len(i.text)) }
func (i residentFileInfo) Mode() fs.FileMode  { return 0o644 }
func (i residentFileInfo) ModTime() time.Time { return i.modified }
func (i residentFileInfo) IsDir() bool        { return false }
func (i residentFileInfo) Sys() any           { return nil }
