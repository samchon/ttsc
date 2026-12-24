// unicorn/no-unnecessary-polyfills: rejects imports of polyfill packages
// (`core-js/…`, `object-assign`, `es6-promise`, …) for APIs every targeted
// runtime already supports natively. The signal is "this dependency is dead
// weight for our `engines.node` / Browserslist floor".
//
// Port of eslint-plugin-unicorn 71.1.0 `rules/no-unnecessary-polyfills.js`
// backed by the pinned dataset in `polyfill_data_gen.json` (see
// `packages/lint/tools/polyfilldata/generate.mjs` for provenance and
// regeneration). Target resolution follows upstream exactly:
//
//  1. The `targets` option: a Browserslist query string or array is resolved
//     against the linted file's directory with the `production` environment;
//     a targets object goes to the core-js-compat targets parser directly.
//  2. Without the option, or with an empty string, standard Browserslist config
//     discovery from the file's directory (`browserslist` / `.browserslistrc`
//     files, `package.json` `browserslist` keys and env sections,
//     `BROWSERSLIST*` environment overrides).
//  3. As a last resort, the `engines` field of the nearest `package.json`.
//
// Any resolution error leaves the rule silent for the file, mirroring
// upstream's try/catch; queries that need inputs a native host lacks
// (`extends`, `supports`, regional usage, `baseline`, `current node`) resolve
// as errors — see `polyfill_browserslist.go`. Unavailable-feature sets are
// cached by the versions the targets resolve to (never by location), and every
// cycle reads the files again, so config edits are honored by long-lived hosts.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/no-unnecessary-polyfills.md
package linthost

import (
  "encoding/json"
  "fmt"
  "path/filepath"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
)

const unicornNoUnnecessaryPolyfillsUseBuiltIn = "Use built-in instead."

func unicornNoUnnecessaryPolyfillsCoreJsMessage(coreJsModule string) string {
  return "All polyfilled features imported from `" + coreJsModule +
    "` are available as built-ins. Use the built-ins instead."
}

type unicornNoUnnecessaryPolyfills struct{ optionsRule }

func (unicornNoUnnecessaryPolyfills) Name() string { return "unicorn/no-unnecessary-polyfills" }
func (unicornNoUnnecessaryPolyfills) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportDeclaration, shimast.KindCallExpression}
}

// ReadsExternalState marks this rule dynamic for per-file AST caching because
// it reads package.json, Browserslist config files, and the current clock.
func (unicornNoUnnecessaryPolyfills) ReadsExternalState() bool { return true }

type unicornNoUnnecessaryPolyfillsOptions struct {
  Targets json.RawMessage `json:"targets"`
}

var unicornNoUnnecessaryPolyfillsOptionsCache = newRuleOptionsCache(unicornNoUnnecessaryPolyfillsDecodeOptions)

func (unicornNoUnnecessaryPolyfills) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornNoUnnecessaryPolyfillsOptionsCache.get(raw)
  return err
}

// unicornNoUnnecessaryPolyfillsDecodeOptions enforces the upstream JSON
// schema: one object whose only property is `targets`, itself a string,
// array, or object.
func unicornNoUnnecessaryPolyfillsDecodeOptions(raw json.RawMessage) (unicornNoUnnecessaryPolyfillsOptions, error) {
  options := unicornNoUnnecessaryPolyfillsOptions{}
  trimmed := strings.TrimSpace(string(raw))
  if trimmed == "" || trimmed == "null" {
    return options, nil
  }
  if trimmed[0] != '{' {
    return options, fmt.Errorf("unicorn/no-unnecessary-polyfills options must be an object")
  }
  if err := decodeStrictJSON(raw, &options); err != nil {
    return options, fmt.Errorf(
      "unicorn/no-unnecessary-polyfills options may contain only `targets`: %w", err)
  }
  targets := strings.TrimSpace(string(options.Targets))
  if targets == "" {
    return options, nil
  }
  switch targets[0] {
  case '"', '[', '{':
    return options, nil
  }
  return options, fmt.Errorf(
    "unicorn/no-unnecessary-polyfills `targets` must be a Browserslist query string, an array of queries, or a targets object")
}

func (unicornNoUnnecessaryPolyfills) Check(ctx *Context, node *shimast.Node) {
  literal := unicornNoUnnecessaryPolyfillsSpecifier(node)
  if literal == nil {
    return
  }
  importedModule := stringLiteralText(literal)
  if strings.HasPrefix(importedModule, ".") || strings.HasPrefix(importedModule, "/") {
    return
  }

  options, err := unicornNoUnnecessaryPolyfillsOptionsCache.getForContext(ctx)
  if err != nil {
    // Engine construction already reported malformed options as a
    // configuration error; stay side-effect-free here.
    return
  }

  data := loadPolyfillData()
  coreJsModule := strings.Replace(importedModule, "core-js-pure", "core-js", 1)
  if features, isEntry := data.Entries[coreJsModule]; isEntry {
    unavailable, ok := unicornNoUnnecessaryPolyfillsUnavailableSet(ctx, options)
    if !ok {
      return
    }
    if len(features) > 1 {
      if unicornNoUnnecessaryPolyfillsFeaturesAvailable(features, unavailable) {
        ctx.Report(literal, unicornNoUnnecessaryPolyfillsCoreJsMessage(importedModule))
      }
    } else if len(features) == 0 || !unicornNoUnnecessaryPolyfillsHas(unavailable, features[0]) {
      ctx.Report(literal, unicornNoUnnecessaryPolyfillsUseBuiltIn)
    }
    return
  }

  normalizedImportedModule := strings.ToLower(importedModule)
  candidates := polyfillGetCandidates(normalizedImportedModule)
  if candidates == nil {
    return
  }
  polyfill := polyfillBestMatch(candidates, importedModule)
  if polyfill == nil {
    return
  }
  unavailable, ok := unicornNoUnnecessaryPolyfillsUnavailableSet(ctx, options)
  if !ok {
    return
  }

  if _, direct := polyfillDirectFeatureCheck[normalizedImportedModule]; direct {
    // These legacy aliases target one built-in feature, while the matching
    // `core-js/full/*` module now bundles extra `esnext` features that can
    // still be unavailable.
    if !unicornNoUnnecessaryPolyfillsHas(unavailable, polyfill.feature) {
      ctx.Report(literal, unicornNoUnnecessaryPolyfillsUseBuiltIn)
    }
    return
  }

  parts := strings.Split(polyfill.feature, ".")
  namespace := ""
  if len(parts) > 1 {
    namespace = parts[1]
  }
  method := ""
  if len(parts) > 2 {
    method = parts[2]
  }
  entryKey := "core-js/full/" + namespace
  if method != "" {
    entryKey += "/" + method
  }
  if matched, isEntry := data.Entries[entryKey]; isEntry &&
    unicornNoUnnecessaryPolyfillsFeaturesAvailable(matched, unavailable) {
    ctx.Report(literal, unicornNoUnnecessaryPolyfillsUseBuiltIn)
  }
}

// unicornNoUnnecessaryPolyfillsSpecifier extracts the checked module
// specifier: a static import's source, a dynamic `import(...)` source, or a
// static `require(...)` argument — string literals only, like upstream's
// Literal listener.
func unicornNoUnnecessaryPolyfillsSpecifier(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindImportDeclaration:
    imp := node.AsImportDeclaration()
    if imp == nil || imp.ModuleSpecifier == nil || imp.ModuleSpecifier.Kind != shimast.KindStringLiteral {
      return nil
    }
    return imp.ModuleSpecifier
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil || call.Expression == nil || call.Arguments == nil {
      return nil
    }
    if call.Expression.Kind == shimast.KindImportKeyword {
      if len(call.Arguments.Nodes) < 1 {
        return nil
      }
      if source := call.Arguments.Nodes[0]; source != nil && source.Kind == shimast.KindStringLiteral {
        return source
      }
      return nil
    }
    // isStaticRequire: a plain, non-optional `require` call with exactly one
    // string-literal argument.
    if !readsRequire(call.Expression) || call.QuestionDotToken != nil {
      return nil
    }
    if len(call.Arguments.Nodes) != 1 {
      return nil
    }
    if argument := call.Arguments.Nodes[0]; argument != nil && argument.Kind == shimast.KindStringLiteral {
      return argument
    }
  }
  return nil
}

// unicornNoUnnecessaryPolyfillsTargets names what decides the unavailable set
// within one cycle: discovery starts at the file's directory.
type unicornNoUnnecessaryPolyfillsTargets struct {
  dirname, currentDirectory, targets string
}

// unicornNoUnnecessaryPolyfillsUnavailableSet returns the unavailable-feature
// set of the linted file's targets. `ok` is false when no targets resolve.
//
// Every import that names a polyfill asks, and discovery reads the disk at each
// directory up to the root, so the files of one directory share one answer
// within a cycle. The next cycle reads the disk again.
func unicornNoUnnecessaryPolyfillsUnavailableSet(ctx *Context, options unicornNoUnnecessaryPolyfillsOptions) (map[string]struct{}, bool) {
  inputs := ctx.unwatchedInputs()
  key := unicornNoUnnecessaryPolyfillsTargets{
    dirname:          filepath.Dir(string(ctx.File.FileName())),
    currentDirectory: ctx.CurrentDirectory,
    targets:          string(options.Targets),
  }
  if known, ok := ctx.cycleValue(key); ok {
    set := known.(map[string]struct{})
    return set, set != nil
  }
  set, _ := unicornNoUnnecessaryPolyfillsResolveSet(browserslistOpts{
    path:  key.dirname,
    env:   "production",
    now:   inputs.Now,
    files: unicornNoUnnecessaryPolyfillsFiles(ctx, inputs),
  }, options)
  ctx.setCycleValue(key, set)
  return set, set != nil
}

// unicornNoUnnecessaryPolyfillsFiles returns what this cycle knows about the
// files of discovery. The directories of a project share most of their parents.
func unicornNoUnnecessaryPolyfillsFiles(ctx *Context, inputs ruleInputs) *browserslistFiles {
  files := newBrowserslistFiles(inputs, ctx.CurrentDirectory)
  if ctx.cycleMemo == nil {
    return files
  }
  type cycleKey struct{ currentDirectory string }
  shared, _ := ctx.cycleMemo.values.LoadOrStore(cycleKey{ctx.CurrentDirectory}, files)
  return shared.(*browserslistFiles)
}

// unicornNoUnnecessaryPolyfillsResolveSet resolves the targets for opts.path
// (option → Browserslist config discovery → package.json engines) and returns
// the cached unavailable-feature set. `ok` is false when no targets resolve,
// which silences the rule like upstream's early returns and catch blocks.
func unicornNoUnnecessaryPolyfillsResolveSet(opts browserslistOpts, options unicornNoUnnecessaryPolyfillsOptions) (map[string]struct{}, bool) {
  var targets interface{}
  rawTargets := strings.TrimSpace(string(options.Targets))
  switch {
  case rawTargets == "" || rawTargets == "null" || rawTargets == `""`:
    // Upstream asks whether the option is truthy, so an empty text is none.
    config, found, err := browserslistLoadConfig(opts)
    if err != nil {
      return nil, false
    }
    if found {
      opts.inConfig = true
      resolved, resolveErr := browserslistResolve(config, true, opts)
      if resolveErr != nil {
        return nil, false
      }
      targets = unicornNoUnnecessaryPolyfillsBrowserList(resolved)
    } else {
      engines, enginesFound := unicornNoUnnecessaryPolyfillsEngines(opts.files, opts.path)
      if !enginesFound {
        return nil, false
      }
      targets = engines
    }
  case rawTargets[0] == '{':
    parsed, err := browserslistParseOrderedJSON(options.Targets)
    if err != nil {
      return nil, false
    }
    targets = parsed
  default:
    var queries []string
    if rawTargets[0] == '"' {
      var query string
      if err := json.Unmarshal(options.Targets, &query); err != nil {
        return nil, false
      }
      queries = []string{query}
    } else if err := json.Unmarshal(options.Targets, &queries); err != nil {
      return nil, false
    }
    resolved, err := browserslistResolve(queries, true, opts)
    if err != nil {
      return nil, false
    }
    targets = unicornNoUnnecessaryPolyfillsBrowserList(resolved)
  }

  // core-js-compat resolves a `browsers` query itself, from the current
  // directory and without an environment.
  set := polyfillUnavailableFeatureSet(targets, browserslistOpts{path: opts.files.directory, now: opts.now, files: opts.files})
  return set, set != nil
}

// unicornNoUnnecessaryPolyfillsBrowserList converts a resolved Browserslist
// result into the value shape the targets parser re-resolves, mirroring
// upstream where `getTargets` hands the raw array back to core-js-compat.
func unicornNoUnnecessaryPolyfillsBrowserList(resolved []string) []interface{} {
  list := make([]interface{}, len(resolved))
  for i, item := range resolved {
    list[i] = item
  }
  return list
}

// unicornNoUnnecessaryPolyfillsEngines mirrors readPackageJson().engines: the
// nearest package.json above the file, parsed leniently (failures read as "no
// package.json"). BROWSERSLIST_ROOT_PATH does not bound this search, which is
// none of Browserslist's.
func unicornNoUnnecessaryPolyfillsEngines(files *browserslistFiles, dirname string) (interface{}, bool) {
  packageJsonPath, err := browserslistEachParent(files, dirname, false, func(dir string) (string, error) {
    if candidate := filepath.Join(dir, "package.json"); files.kind(candidate) == entryFile {
      return candidate, nil
    }
    return "", nil
  })
  if err != nil || packageJsonPath == "" {
    return nil, false
  }
  content, readErr := files.read(packageJsonPath)
  if readErr != nil {
    return nil, false
  }
  parsed, parseErr := browserslistParseOrderedJSON(packagemanifest.Text(content))
  if parseErr != nil {
    return nil, false
  }
  object, isObject := parsed.(*browserslistOrderedObject)
  if !isObject {
    return nil, false
  }
  engines, has := object.get("engines")
  if !has || !polyfillJSTruthy(engines) {
    return nil, false
  }
  return engines, true
}

// unicornNoUnnecessaryPolyfillsFeaturesAvailable mirrors
// areFeaturesAvailable: every feature must be available, where an
// unavailable esnext.* feature listed next to its stabilized es.* twin is
// read as available (core-js-compat only reports the es.* form).
func unicornNoUnnecessaryPolyfillsFeaturesAvailable(features []string, unavailable map[string]struct{}) bool {
  for _, feature := range features {
    if !unicornNoUnnecessaryPolyfillsHas(unavailable, feature) {
      continue
    }
    if strings.HasPrefix(feature, "esnext.") {
      stabilized := "es." + strings.TrimPrefix(feature, "esnext.")
      twinListed := false
      for _, candidate := range features {
        if candidate == stabilized {
          twinListed = true
          break
        }
      }
      if twinListed {
        continue
      }
    }
    return false
  }
  return true
}

func unicornNoUnnecessaryPolyfillsHas(set map[string]struct{}, feature string) bool {
  _, has := set[feature]
  return has
}

func init() {
  Register(unicornNoUnnecessaryPolyfills{})
}
