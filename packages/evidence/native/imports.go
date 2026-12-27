package evidence

import (
  "bytes"
  "cmp"
  "encoding/json"
  "path"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
)

// importBinding is one name a module brings into scope, and where it came from.
//
// Imported is empty for a namespace import, which contributes no segment of its
// own: `import * as api` makes `api.functional` mean `functional` inside the
// resolved module, while `import { ISale }` makes `ISale` mean `ISale` there.
type importBinding struct {
  Local     string
  Specifier string
  Imported  string
  Namespace bool
  TypeOnly  bool
}

// collectImportBindings indexes a file's imports by the local name each binds.
//
// Type-only imports are included deliberately. A citation-only import should be
// `import type`, because it is erased at emit and creates no runtime dependency
// or cycle — so the form the rule recommends must be the form it can resolve.
func collectImportBindings(file *shimast.SourceFile) map[string]importBinding {
  bindings := map[string]importBinding{}
  if file == nil || file.Statements == nil {
    return bindings
  }
  for _, statement := range file.Statements.Nodes {
    if statement == nil {
      continue
    }
    if statement.Kind == shimast.KindImportEqualsDeclaration {
      // `import x = require("m")` names the module as a whole, as a namespace
      // import does. `import x = A.B` names no module.
      declaration := statement.AsImportEqualsDeclaration()
      if declaration == nil || declaration.ModuleReference == nil || declaration.ModuleReference.Kind != shimast.KindExternalModuleReference {
        continue
      }
      name := declarationName(statement.Name())
      specifier := stringLiteralText(declaration.ModuleReference.AsExternalModuleReference().Expression)
      if name != "" && specifier != "" {
        bindings[name] = importBinding{Local: name, Specifier: specifier, Namespace: true, TypeOnly: declaration.IsTypeOnly}
      }
      continue
    }
    if statement.Kind != shimast.KindImportDeclaration {
      continue
    }
    declaration := statement.AsImportDeclaration()
    if declaration == nil || declaration.ImportClause == nil {
      continue
    }
    specifier := stringLiteralText(declaration.ModuleSpecifier)
    if specifier == "" {
      continue
    }
    clause := declaration.ImportClause.AsImportClause()
    if clause == nil {
      continue
    }
    if name := declarationName(declaration.ImportClause.Name()); name != "" {
      bindings[name] = importBinding{
        Local:     name,
        Specifier: specifier,
        Imported:  "default",
        TypeOnly:  clause.IsTypeOnly(),
      }
    }
    if clause.NamedBindings == nil {
      continue
    }
    switch clause.NamedBindings.Kind {
    case shimast.KindNamespaceImport:
      if name := declarationName(clause.NamedBindings.Name()); name != "" {
        bindings[name] = importBinding{
          Local:     name,
          Specifier: specifier,
          Namespace: true,
          TypeOnly:  clause.IsTypeOnly(),
        }
      }
    case shimast.KindNamedImports:
      named := clause.NamedBindings.AsNamedImports()
      if named == nil || named.Elements == nil {
        continue
      }
      for _, element := range named.Elements.Nodes {
        if element == nil || element.Kind != shimast.KindImportSpecifier {
          continue
        }
        specifierNode := element.AsImportSpecifier()
        if specifierNode == nil {
          continue
        }
        local := declarationName(element.Name())
        imported := local
        if specifierNode.PropertyName != nil {
          imported = declarationName(specifierNode.PropertyName)
        }
        if local == "" || imported == "" {
          continue
        }
        bindings[local] = importBinding{
          Local:     local,
          Specifier: specifier,
          Imported:  imported,
          TypeOnly:  clause.IsTypeOnly() || specifierNode.IsTypeOnly,
        }
      }
    }
  }
  return bindings
}

func stringLiteralText(node *shimast.Node) string {
  if node == nil || node.Kind != shimast.KindStringLiteral {
    return ""
  }
  return node.Text()
}

// typeScriptModuleExtensions are the suffixes an extensionless specifier may
// take, a source file before the declaration file that would describe it.
var typeScriptModuleExtensions = []string{
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".d.ts",
  ".d.mts",
  ".d.cts",
}

// moduleCandidates lists the files a specifier may denote, most specific first.
//
// The `.js` rewrite is not a convenience: under `nodenext` a TypeScript source
// must spell its sibling as `./x.js`, so refusing to map it back would make the
// correct import form unresolvable.
func moduleCandidates(base string) []string {
  if isTypeScriptPath(base) {
    return []string{base}
  }
  substitutions := map[string][]string{
    ".js":  {".ts", ".tsx", ".d.ts"},
    ".jsx": {".tsx", ".ts", ".d.ts"},
    ".mjs": {".mts", ".d.mts"},
    ".cjs": {".cts", ".d.cts"},
  }
  if extensions, emitted := substitutions[path.Ext(base)]; emitted {
    stripped := strings.TrimSuffix(base, path.Ext(base))
    candidates := make([]string, 0, len(extensions))
    for _, extension := range extensions {
      candidates = append(candidates, stripped+extension)
    }
    return candidates
  }
  candidates := []string{}
  for _, extension := range typeScriptModuleExtensions {
    candidates = append(candidates, base+extension)
  }
  return append(candidates, directoryCandidates(base)...)
}

// directoryCandidates lists the files that answer for a directory.
func directoryCandidates(directory string) []string {
  candidates := make([]string, 0, len(typeScriptModuleExtensions))
  for _, extension := range typeScriptModuleExtensions {
    candidates = append(candidates, path.Join(directory, "index"+extension))
  }
  return candidates
}

// isRelativeSpecifier reports whether a specifier starts at the module that
// writes it. A bare `.` or `..` does, although no slash follows.
func isRelativeSpecifier(specifier string) bool {
  first, _, _ := strings.Cut(specifier, "/")
  return first == "." || first == ".."
}

// namesDirectory reports whether a relative specifier can only mean a
// directory: `..`, `./` and `./nested/` never name the file beside it.
func namesDirectory(specifier string) bool {
  last := specifier[strings.LastIndex(specifier, "/")+1:]
  return last == "" || last == "." || last == ".."
}

// splitPackageSpecifier separates a package name from a deep-import subpath,
// keeping the leading segment of a scoped name attached to its scope.
func splitPackageSpecifier(specifier string) (string, string) {
  segments := strings.Split(specifier, "/")
  if len(segments) == 0 || segments[0] == "" {
    return "", ""
  }
  count := 1
  if strings.HasPrefix(segments[0], "@") {
    if len(segments) < 2 {
      return "", ""
    }
    count = 2
  }
  name := strings.Join(segments[:count], "/")
  subpath := strings.Join(segments[count:], "/")
  if subpath != "" {
    subpath = "./" + subpath
  }
  return name, subpath
}

// readPackageManifest decodes an installed package's manifest as Node and
// TypeScript read it, a leading byte order mark included, or returns nil when
// it is absent or malformed.
func readPackageManifest(root string, relative string, readers ...evidenceInputReader) map[string]json.RawMessage {
  inputs := inputReader(readers)
  content, err := inputs.ReadFile(path.Join(strings.ReplaceAll(root, "\\", "/"), relative))
  if err != nil {
    return nil
  }
  manifest := map[string]json.RawMessage{}
  if err := packagemanifest.Unmarshal(content, &manifest); err != nil {
    return nil
  }
  return manifest
}

// packageTypeEntries lists where a manifest may keep the declarations of one
// subpath, in the order they are tried. An empty subpath is the package entry.
//
// Only `typesVersions` needs more than one answer. It redirects the file another
// field names, may offer several targets, and leaves that file standing when no
// target is installed.
func packageTypeEntries(
  manifest map[string]json.RawMessage,
  subpath string,
) []string {
  key := "."
  if subpath != "" {
    key = subpath
  }
  if entry := exportsEntry(manifest["exports"], key, typeConditionEntry); entry != "" {
    return []string{entry}
  }
  field := func(name string) string {
    var value string
    if err := json.Unmarshal(manifest[name], &value); err != nil {
      return ""
    }
    return value
  }
  declared := ""
  redirected := subpath
  if subpath == "" {
    // The compiler reads `typings` first and skips an empty field.
    declared = cmp.Or(field("typings"), field("types"))
    redirected = cmp.Or(declared, field("main"), "index")
  }
  entries := typesVersionsEntries(manifest["typesVersions"], path.Clean(redirected))
  if declared != "" {
    return append(entries, declared)
  }
  // Every declaration channel above has been asked first, because a package
  // that names one has said where its declarations are and its runtime entry
  // is not it. Only when none answers is the runtime entry considered, and
  // only when it names TypeScript: a source-first workspace package has no
  // other way to say where its entry is.
  if entry := exportsEntry(manifest["exports"], key, runtimeConditionEntry); entry != "" {
    return append(entries, entry)
  }
  if subpath != "" {
    return append(entries, subpath)
  }
  if entry := typeScriptEntryTarget(field("main")); entry != "" {
    return append(entries, entry)
  }
  return entries
}

// typeScriptEntryTarget returns target when it names TypeScript itself.
//
// A published package points its runtime entry at emitted JavaScript and keeps
// its declarations behind a `types` condition, so following that entry would
// address the wrong file. A source-first workspace package has no emit to point
// at: pnpm links `packages/api` into `node_modules`, and its entry names
// `./src/index.ts`, which is both what a consumer imports and where the
// declarations are. Refusing it there leaves a linked package with no
// resolvable entry, and a reference that cannot find its entry publishes its
// units under the module that matched instead — which is how
// `functional.health.get` collapses to `get`.
func typeScriptEntryTarget(target string) string {
  for _, extension := range typeScriptModuleExtensions {
    if strings.HasSuffix(target, extension) {
      return target
    }
  }
  return ""
}

// exportsEntry reads one entry of an exports map with read.
//
// The map may be a bare string, a condition object, or a subpath object whose
// values are either. The first two describe the package entry alone.
func exportsEntry(raw json.RawMessage, key string, read func(json.RawMessage) string) string {
  object := map[string]json.RawMessage{}
  if err := json.Unmarshal(raw, &object); err != nil {
    object = nil
  }
  if _, subpaths := object["."]; subpaths || key != "." {
    target, matched := exportsSubpath(object, key)
    return strings.ReplaceAll(read(target), "*", matched)
  }
  return read(raw)
}

// exportsSubpath finds the target of a subpath and the text its `*` stands for.
// An exact key wins over every pattern, then the longest prefix, then the
// longest key. As in TypeScript, and unlike in Node, the `*` may stand for
// nothing.
func exportsSubpath(object map[string]json.RawMessage, key string) (json.RawMessage, string) {
  if target, exact := object[key]; exact {
    return target, ""
  }
  var target json.RawMessage
  best, before, matched := "", "", ""
  for pattern, value := range object {
    prefix, suffix, wildcard := strings.Cut(pattern, "*")
    if !wildcard || len(key) < len(prefix)+len(suffix) ||
      !strings.HasPrefix(key, prefix) || !strings.HasSuffix(key, suffix) {
      continue
    }
    if best != "" && cmp.Or(cmp.Compare(len(prefix), len(before)), cmp.Compare(len(pattern), len(best))) <= 0 {
      continue
    }
    best, before, target = pattern, prefix, value
    matched = key[len(prefix) : len(key)-len(suffix)]
  }
  return target, matched
}

// typeConditionEntry returns the declaration file a target names, or nothing.
//
// Only a path at or below a `types` condition counts, because a citation
// addresses declarations rather than the runtime entry the other conditions
// name. [runtimeConditionEntry] answers for the package that has no declaration
// channel at all.
func typeConditionEntry(raw json.RawMessage) string {
  return declaredConditionEntry(raw, false)
}

func declaredConditionEntry(raw json.RawMessage, declared bool) string {
  var direct string
  if err := json.Unmarshal(raw, &direct); err == nil {
    if declared {
      return direct
    }
    return ""
  }
  members := jsonMembers(raw)
  for _, member := range members {
    name, version, ranged := strings.Cut(member.Name, "@")
    if name != "types" || ranged && !shimcore.TypeScriptVersionSatisfiesRange(version) {
      continue
    }
    if entry := declaredConditionEntry(member.Value, true); entry != "" {
      return entry
    }
  }
  return followConditions(members, func(nested json.RawMessage) string {
    return declaredConditionEntry(nested, declared)
  })
}

// runtimeConditionEntry returns the file a consumer runs, and only when it
// names TypeScript: it is the declarations then, which is the source-first
// workspace package [typeScriptEntryTarget] describes.
func runtimeConditionEntry(raw json.RawMessage) string {
  var direct string
  if err := json.Unmarshal(raw, &direct); err == nil {
    return typeScriptEntryTarget(direct)
  }
  return followConditions(jsonMembers(raw), runtimeConditionEntry)
}

// followConditions reads the first condition that yields an entry. The order is
// ours: a citation belongs to no module kind, so the modern one is asked first.
func followConditions(members []jsonMember, read func(json.RawMessage) string) string {
  for _, condition := range []string{"import", "default", "require", "node"} {
    for _, member := range members {
      if member.Name != condition {
        continue
      }
      if entry := read(member.Value); entry != "" {
        return entry
      }
    }
  }
  return ""
}

// typesVersionsEntries lists the files a `typesVersions` map redirects a
// package-relative path to, as TypeScript reads it: the first range in the
// manifest that admits the running compiler decides alone, its exact path wins
// over its patterns, and the pattern with the longest prefix wins among those.
func typesVersionsEntries(raw json.RawMessage, module string) []string {
  for _, version := range jsonMembers(raw) {
    if !shimcore.TypeScriptVersionSatisfiesRange(version.Name) {
      continue
    }
    var targets json.RawMessage
    matched := ""
    longest := -1
    for _, mapping := range jsonMembers(version.Value) {
      if mapping.Name == module {
        matched, targets = "", mapping.Value
        break
      }
      prefix, suffix, wildcard := strings.Cut(mapping.Name, "*")
      if !wildcard || len(prefix) <= longest ||
        len(module) < len(prefix)+len(suffix) ||
        !strings.HasPrefix(module, prefix) ||
        !strings.HasSuffix(module, suffix) {
        continue
      }
      longest = len(prefix)
      matched, targets = module[len(prefix):len(module)-len(suffix)], mapping.Value
    }
    var entries []string
    if err := json.Unmarshal(targets, &entries); err != nil {
      return nil
    }
    for index, entry := range entries {
      entries[index] = strings.Replace(entry, "*", matched, 1)
    }
    return entries
  }
  return nil
}

type jsonMember struct {
  Name  string
  Value json.RawMessage
}

// jsonMembers returns an object's members in written order, which a Go map
// loses, or nothing when raw is not a JSON object.
func jsonMembers(raw json.RawMessage) []jsonMember {
  decoder := json.NewDecoder(bytes.NewReader(raw))
  if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
    return nil
  }
  members := []jsonMember{}
  for decoder.More() {
    token, err := decoder.Token()
    name, named := token.(string)
    if err != nil || !named {
      return nil
    }
    member := jsonMember{Name: name}
    if err := decoder.Decode(&member.Value); err != nil {
      return nil
    }
    members = append(members, member)
  }
  return members
}
