package evidence

import (
  "encoding/json"
  "io/fs"
  "path"
  "path/filepath"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// typeScriptLoader materializes TypeScript inventories for a reference
// population, from the Program where possible and from disk where necessary.
//
// Disk parsing is not an optimization detail, it is the requirement. A package
// symbol that nothing imports is absent from the Program by definition, and
// that symbol is precisely the one an obligation needs to name — an evidence
// graph exists to report the operation the frontend never called.
type typeScriptLoader struct {
  *typeScriptFiles
  // boundary is the root that a loader stays inside; nil lets it go anywhere.
  boundary *populationBase
  // The answers below depend on the boundary. What several references of one
  // evaluation ask alike is answered once.
  resolved   map[string]string
  failures   map[string]string
  traversals map[string]traversedPopulation
}

// typeScriptFiles is what the loaders of one evaluation share: the Program, the
// files parsed from disk and where each of them is.
type typeScriptFiles struct {
  // physical answers a Program source's link-free path; nil asks the disk.
  physical func(fileName string) (string, bool)
  // target answers what the Program resolved a specifier to; nil knows nothing.
  target func(importer string, specifier string) (string, bool)
  // modules records what the loaders took from the Program.
  modules           *loadedModules
  inputs            evidenceInputReader
  projectKey        string
  root              string
  identityRoot      string
  identityRootReady bool
  rawProgram        map[string]*artifactInventory
  rawSources        []*shimast.SourceFile
  programIndexed    bool
  program           map[string]*artifactInventory
  programIDs        map[string]*artifactInventory
  programSources    map[string]*shimast.SourceFile
  programSourceIDs  map[string]*shimast.SourceFile
  parsed            map[string]*artifactInventory
  parseFailures     map[string]string
  identities        map[string]typeScriptModuleIdentity
  physicalDirs      map[string]typeScriptModuleIdentity
  // hosted remembers PhysicalSource answers under every spelling a loader
  // reconstructs, so a program file is not resolved from disk again.
  hosted   map[string]string
  installs map[string]installedPackageLocation
  walks    map[string]walkedPackage
  rooted   map[string]*rootedPopulation
}

func newTypeScriptLoaderWithSources(
  root string,
  program map[string]*artifactInventory,
  sources []*shimast.SourceFile,
  inputs evidenceInputReader,
) *typeScriptLoader {
  normalizedRoot := strings.ReplaceAll(root, "\\", "/")
  files := &typeScriptFiles{
    modules:          &loadedModules{},
    inputs:           inputs,
    projectKey:       normalizedRoot,
    root:             normalizedRoot,
    rawProgram:       program,
    rawSources:       sources,
    program:          map[string]*artifactInventory{},
    programIDs:       map[string]*artifactInventory{},
    programSources:   map[string]*shimast.SourceFile{},
    programSourceIDs: map[string]*shimast.SourceFile{},
    parsed:           map[string]*artifactInventory{},
    parseFailures:    map[string]string{},
    identities:       map[string]typeScriptModuleIdentity{},
    physicalDirs:     map[string]typeScriptModuleIdentity{},
    installs:         map[string]installedPackageLocation{},
    walks:            map[string]walkedPackage{},
    rooted:           map[string]*rootedPopulation{},
  }
  return files.loader(nil)
}

// loader makes the loader of one boundary.
func (files *typeScriptFiles) loader(boundary *populationBase) *typeScriptLoader {
  return &typeScriptLoader{
    typeScriptFiles: files,
    boundary:        boundary,
    resolved:        map[string]string{},
    failures:        map[string]string{},
    traversals:      map[string]traversedPopulation{},
  }
}

func (loader *typeScriptLoader) ensureIdentityRoot() string {
  if !loader.identityRootReady {
    root := filepath.Clean(filepath.FromSlash(loader.root))
    // A host that supplies physical paths has already resolved the project
    // root. EvalSymlinks of that root walks every ancestor again on each Check.
    if loader.physical != nil && !strings.Contains(root, "~") {
      loader.identityRoot = filepath.ToSlash(root)
    } else {
      loader.identityRoot, _ = physicalTypeScriptPath(root, loader.inputs)
    }
    loader.identityRootReady = true
  }
  return loader.identityRoot
}

func (loader *typeScriptLoader) ensureProgramIndexed() {
  if loader.programIndexed {
    return
  }
  loader.programIndexed = true
  loader.modules.indexed = true
  loader.ensureIdentityRoot()
  keys := make([]string, 0, len(loader.rawProgram))
  for key := range loader.rawProgram {
    keys = append(keys, key)
  }
  sort.Strings(keys)
  for _, key := range keys {
    inventory := loader.rawProgram[key]
    if inventory.Path == "" {
      // The mark of a population that failed to load names no module.
      continue
    }
    location := loader.projectPath(inventory.Path)
    identity, _ := loader.moduleIdentity(location)
    if inventory.Address != identity && inventory.Source != nil {
      inventory = typeScriptInventories.scanForProject(loader.projectKey, typeScriptModuleAddress(location, identity), inventory.Source)
    }
    current := loader.program[location]
    if current == nil ||
      current.Address != current.Path && inventory.Address == inventory.Path {
      loader.program[location] = inventory
    }
    if loader.programIDs[identity] == nil || location == identity {
      loader.programIDs[identity] = inventory
    }
  }
  for _, file := range loader.rawSources {
    if !isTypeScriptPath(string(file.FileName())) {
      continue
    }
    name := string(file.FileName())
    loader.noteHosted(name)
    location := loader.projectPath(name)
    if loader.program[location] == nil && loader.programSources[location] == nil {
      loader.programSources[location] = file
    }
    identity, _ := loader.moduleIdentity(location)
    if loader.programIDs[identity] == nil &&
      (loader.programSourceIDs[identity] == nil || location == identity) {
      loader.programSourceIDs[identity] = file
    }
  }
  loader.rawProgram = nil
  loader.rawSources = nil
}

func (loader *typeScriptLoader) programModules() []string {
  loader.ensureProgramIndexed()
  seen := map[string]bool{}
  modules := make([]string, 0, len(loader.program)+len(loader.programSources))
  for module := range loader.program {
    seen[module] = true
    modules = append(modules, module)
  }
  for module := range loader.programSources {
    if seen[module] {
      continue
    }
    modules = append(modules, module)
  }
  sort.Strings(modules)
  return modules
}

// inventory returns the scanned form of a project-relative TypeScript file.
//
// The Program's copy wins when it exists so that a file under edit is read as
// the editor has it, not as the disk last saw it.
func (loader *typeScriptLoader) inventory(relative string) (result *artifactInventory) {
  relative = loader.projectPath(relative)
  if problem := loader.boundaryProblem(relative); problem != "" {
    loader.failures[relative] = problem
    return nil
  }
  defer func() {
    if loader.boundary != nil && result != nil && result.Source != nil && len(result.Source.Diagnostics()) != 0 {
      diagnostic := result.Source.Diagnostics()[0]
      loader.failures[relative] = "TypeScript syntax error TS" + decimal(int(diagnostic.Code())) + " at line " + decimal(lineAt(result.Source.Text(), diagnostic.Pos()))
      result = nil
    }
  }()
  if inventory := loader.programInventory(relative); inventory != nil {
    return inventory
  }
  if inventory, cached := loader.parsed[relative]; cached {
    if inventory == nil && loader.parseFailures[relative] != "" {
      loader.failures[relative] = loader.parseFailures[relative]
    }
    return inventory
  }
  loader.parsed[relative] = loader.parse(relative)
  if loader.parsed[relative] == nil {
    loader.parseFailures[relative] = loader.failures[relative]
  }
  return loader.parsed[relative]
}

func (loader *typeScriptLoader) parse(relative string) *artifactInventory {
  relative = loader.projectPath(relative)
  content, err := loader.inputs.ReadFile(resolveProjectPath(loader.root, relative))
  if err != nil {
    loader.failures[relative] = err.Error()
    return nil
  }
  // The parser's file name must be rooted. The read above resolves a relative
  // path against the working directory (only an empty project root leaves one),
  // so anchor the name at that same directory: it names the file that was read.
  absolute, err := filepath.Abs(resolveProjectPath(loader.root, relative))
  if err != nil {
    loader.failures[relative] = err.Error()
    return nil
  }
  fileName, ok := shimtspath.TryRootedFilePathFromAbsolute(absolute)
  if !ok {
    loader.failures[relative] = "the TypeScript source path is not rooted: " + absolute
    return nil
  }
  kind := shimcore.ScriptKindTS
  if strings.HasSuffix(strings.ToLower(relative), ".tsx") {
    kind = shimcore.ScriptKindTSX
  }
  identity, _ := loader.moduleIdentity(relative)
  inventory := diskTypeScriptInventories.parseAndScan(fileName, kind, relative, identity, content)
  return inventory
}

func (loader *typeScriptLoader) failure(relative string) string {
  return loader.failures[relative]
}

// exists reports whether a project-relative TypeScript file can be read at all,
// without paying to scan it.
func (loader *typeScriptLoader) exists(relative string) bool {
  relative = loader.projectPath(relative)
  if loader.programInventory(relative) != nil {
    return true
  }
  return loader.existsOnDisk(relative)
}

// Authored module paths and physical identity keys are separate namespaces.
// Mixing them can mistake a sibling of a linked root for a different sibling
// of the physical project. Identity lookup still recovers its editor snapshot.
func (loader *typeScriptLoader) programInventory(module string) *artifactInventory {
  inventory := loader.findProgramInventory(module)
  if inventory != nil {
    loader.modules.record(inventory, typeScriptModuleAddress(inventory.Path, inventory.Address))
  }
  return inventory
}

func (loader *typeScriptLoader) findProgramInventory(module string) *artifactInventory {
  loader.ensureProgramIndexed()
  if inventory := loader.program[module]; inventory != nil {
    return inventory
  }
  if file := loader.programSources[module]; file != nil {
    identity, _ := loader.moduleIdentity(module)
    inventory := typeScriptInventories.scanForProject(loader.projectKey, typeScriptModuleAddress(module, identity), file)
    loader.program[module] = inventory
    if loader.programIDs[identity] == nil || module == identity {
      loader.programIDs[identity] = inventory
    }
    return inventory
  }
  if len(loader.programIDs) != 0 || len(loader.programSourceIDs) != 0 {
    if identity, ok := loader.moduleIdentity(module); ok {
      if inventory := loader.programIDs[identity]; inventory != nil {
        return inventory
      }
      if file := loader.programSourceIDs[identity]; file != nil {
        inventory := typeScriptInventories.scanForProject(loader.projectKey, typeScriptModuleAddress(module, identity), file)
        loader.programIDs[identity] = inventory
        return inventory
      }
    }
  }
  return nil
}

// existsOnDisk probes the filesystem for an already-normalized path.
//
// The probe is the expensive half of module resolution — one syscall per
// candidate, and a watch cycle resolves every re-export in the population — so
// callers that can answer from the Program should do that first.
func (loader *typeScriptLoader) existsOnDisk(relative string) bool {
  info, err := loader.inputs.Stat(resolveProjectPath(loader.root, relative))
  return err == nil && !info.IsDir()
}

// resolve maps a module specifier written in one file to a project-relative
// path, trying the same candidates TypeScript would.
func (loader *typeScriptLoader) resolve(from string, specifier string) string {
  key := from + "\x00" + specifier
  if cached, exists := loader.resolved[key]; exists {
    return cached
  }
  loader.resolved[key] = loader.resolveUncached(from, specifier)
  if loader.boundary != nil && loader.resolved[key] == "" && loader.failures[from+" -> "+specifier] == "" {
    loader.failures[from+" -> "+specifier] = "the exported module cannot be resolved"
  }
  return loader.resolved[key]
}

func (loader *typeScriptLoader) resolveUncached(
  from string,
  specifier string,
) string {
  failure := from + " -> " + specifier
  relative := isRelativeSpecifier(specifier)
  named := !relative && !strings.HasPrefix(specifier, "/")
  resolved := ""
  if relative {
    resolved = loader.resolveRelative(from, specifier)
  } else if named && loader.boundary == nil {
    // An installed package keeps its own address even if the compiler options
    // map its name elsewhere, because a package reference publishes that one.
    resolved = loader.resolvePackage(specifier)
  }
  if resolved == "" {
    resolved = loader.resolveInProgram(from, specifier)
  }
  if resolved == "" {
    if named && loader.boundary != nil {
      loader.failures[failure] = "a package re-export is outside the explicitly configured root"
    }
    return ""
  }
  if problem := loader.boundaryProblem(resolved); problem != "" {
    loader.failures[failure] = problem
    return ""
  }
  return resolved
}

func (loader *typeScriptLoader) resolveRelative(from string, specifier string) string {
  if loader.boundary != nil {
    if canonical, ok := loader.moduleIdentity(from); ok {
      from = filepath.ToSlash(resolveProjectPath(loader.ensureIdentityRoot(), canonical))
    }
  }
  base := path.Join(path.Dir(from), specifier)
  if namesDirectory(specifier) {
    return loader.firstModule(directoryCandidates(base))
  }
  named, appended := moduleCandidates(base)
  if module := loader.firstModule(named); module != "" {
    return module
  }
  return loader.firstModule(appended)
}

// firstModule returns the first of candidates that is a module, or nothing.
func (loader *typeScriptLoader) firstModule(candidates []string) string {
  for index, candidate := range candidates {
    candidates[index] = loader.projectPath(candidate)
  }
  // The Program answers first, and not only because it answers without a
  // syscall. A module under edit has to be read as the editor has it rather
  // than as the disk last saw it, which is the rule `inventory` states for a
  // file already named. The candidates never include emitted JavaScript, so
  // an emit beside its sources cannot win here.
  for _, candidate := range candidates {
    if loader.programInventory(candidate) != nil {
      return candidate
    }
  }
  for _, candidate := range candidates {
    if loader.existsOnDisk(candidate) {
      return candidate
    }
  }
  return ""
}

// resolveInProgram takes the target the compiler gave a specifier that names no
// file by itself, such as a tsconfig paths alias. Only a module of the Program
// has such an answer.
func (loader *typeScriptLoader) resolveInProgram(from string, specifier string) string {
  if loader.target == nil {
    return ""
  }
  importer := loader.findProgramInventory(from)
  if importer == nil || importer.Source == nil {
    return ""
  }
  question := moduleQuestion{importer: string(importer.Source.FileName()), specifier: specifier}
  target := question.ask(loader.target)
  loader.modules.answer(question, target)
  if !isTypeScriptPath(target) {
    return ""
  }
  if module := loader.projectPath(target); loader.exists(module) {
    return module
  }
  return ""
}

type typeScriptModuleIdentity struct {
  Path     string
  Resolved bool
}

// Module identity follows directory links and file symlinks, while displayed
// paths and published module addresses retain their authored spellings.
// Cache once per evaluation so rooted populations share this filesystem work.
func (loader *typeScriptLoader) moduleIdentity(module string) (string, bool) {
  module = loader.projectPath(module)
  if cached, exists := loader.identities[module]; exists {
    return cached.Path, cached.Resolved
  }
  identityRoot := loader.ensureIdentityRoot()
  absolute := resolveProjectPath(loader.root, module)
  resolved, ok := loader.physicalPath(absolute)
  // Resolve both sides before taking a relative identity. Canonicalizing only
  // the file makes a project junction or Windows 8.3 root leak the checkout's
  // absolute location into every unit ID and invalidate unchanged reviews.
  identity := projectRelativeDisplay(identityRoot, resolved)
  loader.identities[module] = typeScriptModuleIdentity{Path: identity, Resolved: ok}
  return identity, ok
}

// noteHosted records the host's physical path under the spellings a later
// lookup reconstructs from the file name.
func (loader *typeScriptLoader) noteHosted(fileName string) {
  if loader.physical == nil {
    return
  }
  resolved, ok := loader.physical(fileName)
  if !ok {
    return
  }
  if loader.hosted == nil {
    loader.hosted = map[string]string{}
  }
  loader.hosted[filepath.ToSlash(filepath.Clean(fileName))] = resolved
  absolute := resolveProjectPath(loader.root, loader.projectPath(fileName))
  loader.hosted[filepath.ToSlash(filepath.Clean(absolute))] = resolved
}

// physicalPath memoizes resolved parent directories within one evaluation so
// resolving many files under the same directory does not re-walk every ancestor
// link component per file.
func (loader *typeScriptLoader) physicalPath(absolute string) (string, bool) {
  cleaned := filepath.Clean(absolute)
  if resolved, ok := loader.hosted[filepath.ToSlash(cleaned)]; ok {
    return resolved, true
  }
  if loader.physical != nil {
    if resolved, ok := loader.physical(filepath.ToSlash(cleaned)); ok {
      return resolved, true
    }
  }
  dir := filepath.Dir(cleaned)
  if dir == cleaned {
    return physicalTypeScriptPath(cleaned, loader.inputs)
  }
  dirIdentity, cached := loader.physicalDirs[dir]
  if !cached {
    resolvedDir, ok := physicalTypeScriptPath(dir, loader.inputs)
    dirIdentity = typeScriptModuleIdentity{Path: resolvedDir, Resolved: ok}
    loader.physicalDirs[dir] = dirIdentity
  }
  if !dirIdentity.Resolved {
    return physicalTypeScriptPath(cleaned, loader.inputs)
  }
  candidate := filepath.Join(dirIdentity.Path, filepath.Base(cleaned))
  if info, err := loader.inputs.Lstat(candidate); err == nil && info.Mode().IsRegular() {
    // The directory is already physical. A regular file is that directory
    // plus its name; EvalSymlinks would walk the whole path again. A short
    // name still needs the native expansion.
    if !strings.Contains(candidate, "~") {
      return candidate, true
    }
    return expandTypeScriptPath(candidate, loader.inputs), true
  }
  return physicalTypeScriptPath(candidate, loader.inputs)
}

func physicalTypeScriptPath(absolute string, inputs evidenceInputReader) (string, bool) {
  current := filepath.Clean(absolute)
  // A directory link can introduce another link in an already-walked parent.
  // Settle the complete path, with the same finite bound as directory chains.
  for range 32 {
    resolved, ok := resolveLinkedPath(current, inputs)
    if !ok {
      return resolved, false
    }
    resolved = expandTypeScriptPath(resolved, inputs)
    if resolved == current {
      return resolved, true
    }
    current = resolved
  }
  return current, false
}

// An unsaved or deleted file still has an identity. Expand the deepest existing
// prefix so Windows short names do not reappear when EvalSymlinks cannot read
// the complete path, then restore the missing suffix without changing its case.
func expandTypeScriptPath(absolute string, inputs evidenceInputReader) string {
  probe := absolute
  suffix := []string{}
  for {
    if final, err := inputs.EvalSymlinks(probe); err == nil {
      if !strings.EqualFold(final, probe) {
        probe = final
      }
      for index := len(suffix) - 1; index >= 0; index-- {
        probe = filepath.Join(probe, suffix[index])
      }
      return probe
    }
    parent := filepath.Dir(probe)
    if parent == probe {
      return absolute
    }
    suffix = append(suffix, filepath.Base(probe))
    probe = parent
  }
}

func typeScriptModuleAddress(display string, identity string) artifactAddress {
  return artifactAddress{Base: populationBase{Default: true}, Relative: identity, Display: display, Key: identity}
}

// projectPath gives every Program source and module candidate one identity
// relative to the ttsc project. A rooted claim may name the same physical file
// through `../api`, while an import can arrive there through a different
// sequence of sibling segments; resolving both through the project root keeps
// Windows and POSIX separators from creating distinct module identities.
func (loader *typeScriptLoader) projectPath(relative string) string {
  if relative == "" {
    return relative
  }
  // A path that is already a clean, forward-slashed, project-relative name is
  // its own identity. Saying so here matters: module resolution normalizes
  // every candidate of every specifier, and the general form below walks the
  // path twice through the filesystem package to learn nothing.
  if isCleanProjectRelativePath(relative) {
    return relative
  }
  local := filepath.FromSlash(relative)
  absolute := local
  if !filepath.IsAbs(local) {
    absolute = filepath.Join(filepath.FromSlash(loader.root), local)
  }
  projectRelative, err := filepath.Rel(
    filepath.FromSlash(loader.root),
    filepath.Clean(absolute),
  )
  if err != nil {
    return filepath.ToSlash(filepath.Clean(absolute))
  }
  return strings.TrimPrefix(filepath.ToSlash(projectRelative), "./")
}

// isCleanProjectRelativePath reports whether a path is already the identity
// `projectPath` would produce: forward slashes, no drive or leading separator,
// and no empty, `.`, or `..` segment to collapse.
func isCleanProjectRelativePath(value string) bool {
  if value == "" || strings.ContainsRune(value, '\\') {
    return false
  }
  if strings.HasPrefix(value, "/") || filepath.IsAbs(value) {
    return false
  }
  for segment := range strings.SplitSeq(value, "/") {
    if segment == "" || segment == "." || segment == ".." {
      return false
    }
  }
  return true
}

// resolvePackage finds the declaration entry of an installed package.
//
// The entry comes from the `types` condition of an `exports` map, then from
// `typings` or `types` as `typesVersions` redirects it for the running compiler.
// A package that emits JavaScript stops there, because its runtime entry names
// the emit rather than the declarations a citation addresses.
//
// A source-first workspace package is followed one step further: when its
// `exports` target or `main` names TypeScript itself, that file is both the
// entry a consumer imports and the declarations, so it is the entry. This is
// the ordinary shape in a pnpm TypeScript monorepo, where the dependency is a
// link to a package that has no emit to point at.
func (loader *typeScriptLoader) resolvePackage(specifier string) string {
  name, subpath := splitPackageSpecifier(specifier)
  if name == "" {
    return ""
  }
  directory, manifest := loader.installedPackage(name)
  for _, entry := range packageTypeEntries(manifest, subpath) {
    named, appended := moduleCandidates(path.Join(directory, entry))
    for _, candidate := range append(named, appended...) {
      if loader.exists(candidate) {
        return candidate
      }
    }
  }
  return ""
}

// packageEntryModule resolves the declaration entry a package reference starts
// its traversal from.
func (loader *typeScriptLoader) packageEntryModule(name string) string {
  return loader.resolvePackage(name)
}

// installedPackage finds where a package is installed, and its manifest.
//
// Resolution walks up from the project root the way Node's own does, because a
// nested Program does not have its own install. `packages/backend/test` is its
// own ttsc project — `test/tsconfig.json` compiles the tests together with the
// backend source — but the package manager installed into
// `packages/backend/node_modules`, one level above. Looking only beside the
// project root leaves that Program unable to see a dependency it imports, and a
// package reference that cannot read a manifest resolves no entry, which
// publishes its units under the module that matched instead of under the
// specifier a citation can spell.
//
// The walk stops at the filesystem root. A directory that holds no
// `node_modules` for this name simply is not the install, so the loop asks the
// parent rather than concluding the package is absent.
func (loader *typeScriptLoader) installedPackage(
  name string,
) (string, map[string]json.RawMessage) {
  if cached, exists := loader.installs[name]; exists {
    return cached.Directory, cached.Manifest
  }
  directory, manifest := loader.locateInstalledPackage(name)
  loader.installs[name] = installedPackageLocation{
    Directory: directory,
    Manifest:  manifest,
  }
  return directory, manifest
}

// installedPackageLocation caches one upward search. The walk costs a read per
// level, and both the glob base and the entry ask for the same package on every
// rebuild.
type installedPackageLocation struct {
  Directory string
  Manifest  map[string]json.RawMessage
}

func (loader *typeScriptLoader) locateInstalledPackage(
  name string,
) (string, map[string]json.RawMessage) {
  current := filepath.Clean(filepath.FromSlash(loader.root))
  prefix := ""
  for {
    directory := path.Join(prefix, "node_modules", name)
    manifest := readPackageManifest(
      loader.root,
      path.Join(directory, "package.json"),
      loader.inputs,
    )
    if manifest != nil {
      return directory, manifest
    }
    parent := filepath.Dir(current)
    if parent == current {
      break
    }
    current = parent
    prefix = path.Join(prefix, "..")
  }
  return path.Join("node_modules", name), nil
}

// resolveLinkedDirectory returns the directory a path ultimately names, and
// reports whether the chain ended inside the hops this rule follows.
//
// `filepath.EvalSymlinks` answers this for a POSIX symlink but not for a
// Windows junction, which is exactly what pnpm creates for a workspace
// dependency there: it returns the junction unchanged, so a caller that trusts
// it walks the link and finds nothing. `os.Readlink` does report a junction's
// target, and `os.Stat` sees through both, so ask those instead.
//
// The second answer is what separates an exhausted chain from a resolved
// directory, which are one string without it: a caller comparing paths against
// a link that still names another link cannot tell that it holds one, and that
// is how a leaf link stays silent unless the caller is told.
//
// The bound counts links followed, not answers given. A chain that ends exactly
// on the last hop this rule follows has landed on its directory with no
// iteration left to look, and it is a chain the filesystem resolves: Linux and
// Windows follow further, and Darwin stops at this same number, so the boundary
// sits where the strictest platform's does rather than inside it. So the answer
// costs one `os.Lstat` in that case and nothing at all in every other, since
// every earlier ending is a return from inside the loop. Refusing it instead
// would turn a root that works into an error at the boundary, which is what
// this rule exists to keep from happening in the other direction.
func resolveLinkedDirectory(directory string, inputs evidenceInputReader) (string, bool) {
  current := directory
  for range 32 {
    info, err := inputs.Lstat(current)
    if err != nil || info.IsDir() {
      return current, true
    }
    if target, err := inputs.Stat(current); err != nil || !target.IsDir() {
      return current, true
    }
    linked, err := inputs.Readlink(current)
    if err != nil {
      return current, true
    }
    if !filepath.IsAbs(linked) {
      linked = filepath.Join(filepath.Dir(current), linked)
    }
    current = filepath.ToSlash(linked)
  }
  info, err := inputs.Lstat(current)
  return current, err == nil && info.IsDir()
}

// walkedPackage keeps one listing for every reference that narrows the package.
type walkedPackage struct {
  files   []string
  problem string
}

// walk lists the project-relative TypeScript files below a directory.
//
// A package's files are enumerated from disk for the same reason its entry is
// parsed from disk: the ones an obligation most needs to name are precisely the
// ones nothing imported, so the Program cannot be the source of truth.
func (loader *typeScriptLoader) walk(base string) ([]string, string) {
  walked, known := loader.walks[base]
  if !known {
    walked.files, walked.problem = loader.walkUncached(base)
    loader.walks[base] = walked
  }
  return walked.files, walked.problem
}

func (loader *typeScriptLoader) walkUncached(base string) ([]string, string) {
  root := path.Join(loader.root, base)
  // A workspace dependency is a link, not a directory: pnpm installs one that
  // way on every platform, and npm and Yarn do the same for a linked package.
  // `filepath.WalkDir` reports a link as a plain entry and descends into
  // nothing, so walking the spelled path finds no files and the reference
  // looks empty rather than unresolvable. Walk what the link points at, and
  // report the files under the spelled path so addresses stay stable.
  // The bound is not refused here. A package whose chain outruns the resolver
  // walks a link and matches nothing, and the caller already reports that as
  // an empty population rather than passing over it in silence — so what is
  // owed there is a better cause, not a diagnostic that does not exist. A
  // declared base has no such report behind it, which is why
  // `resolvedBaseDirectory` does refuse.
  walked, _ := resolveLinkedDirectory(root, loader.inputs)
  // pnpm junction targets may end in a separator. WalkDir joins each child
  // without it, so match children against the directory's prefix once.
  walkedPrefix := strings.TrimRight(walked, "/")
  found := []string{}
  problem := ""
  // The visitor ends no walk with an error of its own.
  _ = loader.inputs.WalkDir(walked, func(current string, entry fs.DirEntry, err error) error {
    display := filepath.ToSlash(current)
    if walked != root {
      if inside, ok := containedProjectPath(walkedPrefix, display); ok {
        display = path.Join(root, inside)
      } else if display == walked {
        display = root
      }
    }
    if err != nil {
      if problem == "" {
        problem = err.Error()
      }
      if entry != nil && entry.IsDir() {
        return filepath.SkipDir
      }
      return nil
    }
    if entry.IsDir() {
      if entry.Name() == "node_modules" && display != root {
        return filepath.SkipDir
      }
      return nil
    }
    relative, ok := relativeProjectPath(loader.root, display)
    if !ok {
      // An install can sit above the project: a nested Program resolves its
      // dependencies out of an ancestor's `node_modules`. Name such a file
      // through the project the same way a rooted population above the
      // project is named, rather than dropping it and reporting the package
      // as empty.
      relative = loader.projectPath(display)
    }
    if relative == "" || !isTypeScriptPath(relative) {
      return nil
    }
    found = append(found, relative)
    return nil
  })
  sort.Strings(found)
  return found, problem
}

// referenceBase gives the directory a package reference enumerates.
//
// It asks the loader rather than assuming `node_modules` sits beside the
// project root, so the walk and the entry agree on where the package is. A
// nested Program is installed into an ancestor's `node_modules`, and a walk
// that looked only beside its own root would enumerate nothing while the entry
// resolved fine.
func referenceBase(loader *typeScriptLoader, reference referenceSpec) string {
  directory, _ := loader.installedPackage(reference.Package)
  return directory
}
