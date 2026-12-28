// Config and custom-stats discovery for the browserslist port
// (`polyfill_browserslist.go`): a transliteration of browserslist 4.28.6
// `node.js` — `loadConfig`, `findConfig(File)`, `parseConfig`,
// `parsePackage`, `pickEnv`, `getStat`, and `normalizeStats` — with caches of
// one cycle instead of the process (so long-lived hosts never serve stale
// config) and minus `extends` / regional loaders, which need a JS runtime or
// data ttsc does not embed.
package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "path/filepath"
  "regexp"
  "sort"
  "strconv"
  "strings"
  "sync"
  "sync/atomic"
)

// browserslistFiles answers what the resolver asks about files. Each folder with
// a polyfill walks to the root for a configuration, for statistics and for a
// package.json, so the files of a project share one value within a cycle and
// each path is asked once.
type browserslistFiles struct {
  inputs ruleInputs
  // directory is the project's. A relative path starts there, or at the
  // directory of the process when it is empty.
  directory string
  // answers holds a function for each browserslistQuestion.
  answers sync.Map
  // asked counts the questions that reached the disk.
  asked atomic.Int64
}

// browserslistQuestion names what was asked about a path.
type browserslistQuestion struct{ about, path string }

func newBrowserslistFiles(inputs ruleInputs, directory string) *browserslistFiles {
  return &browserslistFiles{inputs: inputs, directory: directory}
}

// browserslistAnswer returns what ask said about path, and calls it only once.
func browserslistAnswer[T any](f *browserslistFiles, about, path string, ask func() (T, error)) (T, error) {
  question := browserslistQuestion{about: about, path: path}
  known, ok := f.answers.Load(question)
  if !ok {
    known, _ = f.answers.LoadOrStore(question, sync.OnceValues(ask))
  }
  return known.(func() (T, error))()
}

// kind returns what path leads to: a file, a directory, or neither.
func (f *browserslistFiles) kind(path string) entryKind {
  kind, _ := browserslistAnswer(f, "kind", path, func() (entryKind, error) {
    f.asked.Add(1)
    info, err := f.inputs.Stat(path)
    if err == nil && info.IsDir() {
      return entryDirectory, nil
    }
    if err == nil && info.Mode().IsRegular() {
      return entryFile, nil
    }
    return entryMissing, err
  })
  return kind
}

// read returns the content of path. No caller may change it.
func (f *browserslistFiles) read(path string) ([]byte, error) {
  return browserslistAnswer(f, "content", path, func() ([]byte, error) {
    f.asked.Add(1)
    return f.inputs.ReadFile(path)
  })
}

// absolute mirrors path.resolve(name) with the project's directory as the
// current one.
func (f *browserslistFiles) absolute(name string) string {
  if f.directory != "" && !filepath.IsAbs(name) {
    name = filepath.Join(f.directory, name)
  }
  // Only a process whose own directory is gone gets an error. It gets no path
  // either, so nothing is found there.
  absolute, _ := filepath.Abs(name)
  return absolute
}

// browserslistPackageConfig is a parsed config: the queries of each environment,
// and the `invalid` marker for a truthy `browserslist` value that is no config,
// which upstream carries through and fails on only when the config is used. An
// empty text is falsy in JavaScript, so the section that holds it is left out.
type browserslistPackageConfig struct {
  sections map[string][]string
  invalid  bool
}

var browserslistSectionPattern = browserslistPattern(`^\s*\[(.+)]\s*$`)
var browserslistCommentPattern = regexp.MustCompile(`#[^\n]*`)

// browserslistLoadConfig mirrors loadConfig: the BROWSERSLIST /
// BROWSERSLIST_CONFIG environment overrides, then config discovery from the
// path. `found` reports a JS-truthy config (an empty query array is still
// truthy, and resolves to an empty browser list).
func browserslistLoadConfig(opts browserslistOpts) (queries []string, found bool, err error) {
  if value := lintGetenv("BROWSERSLIST"); value != "" {
    return []string{value}, true, nil
  }
  if file := lintGetenv("BROWSERSLIST_CONFIG"); file != "" {
    config, parseErr := browserslistParsePackageOrReadConfig(opts.files, opts.files.absolute(file))
    if parseErr != nil {
      return nil, false, parseErr
    }
    return browserslistPickEnv(config, opts)
  }
  config, findErr := browserslistFindConfig(opts.files, opts.path)
  if findErr != nil {
    return nil, false, findErr
  }
  return browserslistPickEnv(config, opts)
}

// browserslistPickEnv mirrors pickEnv over the parsed sections: the one of the
// environment, else `defaults`.
func browserslistPickEnv(config *browserslistPackageConfig, opts browserslistOpts) ([]string, bool, error) {
  if config == nil {
    return nil, false, nil
  }
  if config.invalid {
    return nil, false, newBrowserslistError(
      "Browserslist config should be a string or an array of strings with browser queries")
  }
  name := opts.env
  if name == "" {
    name = lintGetenv("BROWSERSLIST_ENV")
  }
  if name == "" {
    name = lintGetenv("NODE_ENV")
  }
  if name == "" {
    name = "production"
  }
  for _, section := range []string{name, "defaults"} {
    if queries, ok := config.sections[section]; ok {
      return queries, true, nil
    }
  }
  return nil, false, nil
}

func browserslistParsePackageOrReadConfig(files *browserslistFiles, file string) (*browserslistPackageConfig, error) {
  return browserslistAnswer(files, "config", file, func() (*browserslistPackageConfig, error) {
    if filepath.Base(file) == "package.json" {
      return browserslistParsePackage(files, file)
    }
    return browserslistReadConfig(files, file)
  })
}

// browserslistParsePackage mirrors parsePackage. Config-shape problems come
// back as *browserslistConfigError (findConfigFile re-throws those) while
// unreadable / unparsable JSON comes back as a generic error (findConfigFile
// treats the directory as config-free, like upstream's warn-and-ignore).
func browserslistParsePackage(files *browserslistFiles, file string) (*browserslistPackageConfig, error) {
  text, err := files.read(file)
  if err != nil {
    return nil, fmt.Errorf("could not read %s: %w", file, err)
  }
  body := strings.TrimPrefix(string(text), "\uFEFF")
  named := strings.Contains(body, `"browserslist"`)
  if !named && !strings.Contains(body, `"browserlist"`) {
    return nil, nil
  }
  parsed, err := browserslistParseOrderedJSON([]byte(body))
  if err != nil {
    return nil, fmt.Errorf("could not parse %s: %w", file, err)
  }
  manifest := browserslistEntries(parsed)
  if named {
    return browserslistNormalizePackageValue(manifest.values["browserslist"])
  }
  if polyfillJSTruthy(manifest.values["browserlist"]) {
    return nil, newBrowserslistError(
      "`browserlist` key instead of `browserslist` in %s", file)
  }
  return nil, nil
}

// browserslistNormalizePackageValue turns the `browserslist` value of a
// package.json into sections, mirroring the string/array wrapping and the
// `check()` validation. Truthy scalars become the deferred `invalid` config;
// falsy ones read as "no config here".
func browserslistNormalizePackageValue(value interface{}) (*browserslistPackageConfig, error) {
  config := &browserslistPackageConfig{sections: map[string][]string{}}
  switch typed := value.(type) {
  case string, []interface{}:
    return config, config.add("defaults", typed)
  case *browserslistOrderedObject:
    for _, name := range typed.keys {
      if err := config.add(name, typed.values[name]); err != nil {
        return nil, err
      }
    }
    return config, nil
  }
  config.invalid = true
  if !polyfillJSTruthy(value) {
    config = nil
  }
  return config, nil
}

// add mirrors check() for the section name, whose value must be a query or a
// list of them.
func (c *browserslistPackageConfig) add(name string, value interface{}) error {
  queries, ok := browserslistQueryList(value)
  if !ok {
    return newBrowserslistError(
      "Browserslist config should be a string or an array of strings with browser queries")
  }
  if value != "" {
    c.sections[name] = queries
  }
  return nil
}

// browserslistQueryList returns the queries of a decoded text or list of texts,
// and false for any other value.
func browserslistQueryList(value interface{}) ([]string, bool) {
  elements, isList := value.([]interface{})
  if !isList {
    elements = []interface{}{value}
  }
  queries := make([]string, len(elements))
  for i, element := range elements {
    query, isText := element.(string)
    if !isText {
      return nil, false
    }
    queries[i] = query
  }
  return queries, true
}

// browserslistParseConfig mirrors parseConfig for `browserslist` /
// `.browserslistrc` files: strip `#` comments, split lines on newlines AND
// commas, and route queries into `[section]` groups.
func browserslistParseConfig(text string) (*browserslistPackageConfig, error) {
  config := &browserslistPackageConfig{
    sections: map[string][]string{"defaults": {}},
  }
  sections := []string{"defaults"}
  body := browserslistCommentPattern.ReplaceAllString(text, "")
  for _, line := range strings.FieldsFunc(body, func(r rune) bool { return r == '\n' || r == ',' }) {
    line = strings.TrimSpace(line)
    if line == "" {
      continue
    }
    if match := browserslistSectionPattern.FindStringSubmatch(line); match != nil {
      sections = strings.Split(strings.TrimSpace(match[1]), " ")
      for _, section := range sections {
        if _, duplicate := config.sections[section]; duplicate {
          return nil, newBrowserslistError(
            "Duplicate section %s in Browserslist config", section)
        }
        config.sections[section] = []string{}
      }
      continue
    }
    for _, section := range sections {
      config.sections[section] = append(config.sections[section], line)
    }
  }
  return config, nil
}

func browserslistReadConfig(files *browserslistFiles, file string) (*browserslistPackageConfig, error) {
  if files.kind(file) != entryFile {
    return nil, newBrowserslistError("Can't read %s config", file)
  }
  text, err := files.read(file)
  if err != nil {
    return nil, newBrowserslistError("Can't read %s config", file)
  }
  // JavaScript's trim, which upstream applies to each line, removes the mark.
  return browserslistParseConfig(strings.TrimPrefix(string(text), "\uFEFF"))
}

// browserslistPathInRoot mirrors pathInRoot: BROWSERSLIST_ROOT_PATH bounds
// upward walks.
func browserslistPathInRoot(files *browserslistFiles, p string) bool {
  root := lintGetenv("BROWSERSLIST_ROOT_PATH")
  if root == "" {
    return true
  }
  // Between two volumes this gives an error and no path, and path.relative the
  // target itself. Neither starts with two dots.
  relative, _ := filepath.Rel(files.absolute(root), p)
  return !strings.HasPrefix(relative, "..")
}

// browserslistEachParent mirrors eachParent: walk from `file` to the filesystem
// root, or to the one of BROWSERSLIST_ROOT_PATH when bounded, invoking the
// callback on directories until it returns a path.
func browserslistEachParent(files *browserslistFiles, file string, bounded bool, callback func(dir string) (string, error)) (string, error) {
  loc := files.absolute(file)
  for {
    if bounded && !browserslistPathInRoot(files, loc) {
      return "", nil
    }
    if files.kind(loc) == entryDirectory {
      if result, err := callback(loc); err != nil || result != "" {
        return result, err
      }
    }
    parent := filepath.Dir(loc)
    if parent == loc {
      return "", nil
    }
    loc = parent
  }
}

// browserslistFindConfigFile mirrors findConfigFile, including the
// conflicting-config errors and the "ignore unparsable package.json" rule.
func browserslistFindConfigFile(files *browserslistFiles, from string) (string, error) {
  return browserslistEachParent(files, from, true, func(dir string) (string, error) {
    config := filepath.Join(dir, "browserslist")
    pkg := filepath.Join(dir, "package.json")
    rc := filepath.Join(dir, ".browserslistrc")

    var pkgBrowserslist *browserslistPackageConfig
    if files.kind(pkg) == entryFile {
      parsed, err := browserslistParsePackageOrReadConfig(files, pkg)
      if err != nil {
        if _, isBrowserslistError := err.(*browserslistConfigError); isBrowserslistError {
          return "", err
        }
        // Upstream warns and ignores package.json files it cannot parse.
      } else {
        pkgBrowserslist = parsed
      }
    }

    configIsFile := files.kind(config) == entryFile
    rcIsFile := files.kind(rc) == entryFile
    switch {
    case configIsFile && pkgBrowserslist != nil:
      return "", newBrowserslistError(
        "%s contains both browserslist and package.json with browsers", dir)
    case rcIsFile && pkgBrowserslist != nil:
      return "", newBrowserslistError(
        "%s contains both .browserslistrc and package.json with browsers", dir)
    case configIsFile && rcIsFile:
      return "", newBrowserslistError(
        "%s contains both .browserslistrc and browserslist", dir)
    case configIsFile:
      return config, nil
    case rcIsFile:
      return rc, nil
    case pkgBrowserslist != nil:
      return pkg, nil
    }
    return "", nil
  })
}

func browserslistFindConfig(files *browserslistFiles, from string) (*browserslistPackageConfig, error) {
  configFile, err := browserslistFindConfigFile(files, from)
  if err != nil || configFile == "" {
    return nil, err
  }
  return browserslistParsePackageOrReadConfig(files, configFile)
}

// --- custom usage stats -------------------------------------------------------

// browserslistStats is a table of usage by "browser version" in the order JS
// iterates it. JSON null usage values are stored as 0 and tracked separately
// because they skip percentage filters yet still occupy coverage slots.
type browserslistStats struct {
  usage map[string]float64
  order []string
  nulls map[string]bool
}

// browserslistGetStat mirrors getStat: locate a browserslist-stats.json (env
// override or upward walk) and read it. It returns nil when there is none.
func browserslistGetStat(opts browserslistOpts) (*browserslistStats, error) {
  statsPath := lintGetenv("BROWSERSLIST_STATS")
  if statsPath != "" {
    statsPath = opts.files.absolute(statsPath)
  } else {
    statsPath, _ = browserslistEachParent(opts.files, opts.path, true, func(dir string) (string, error) {
      if candidate := filepath.Join(dir, "browserslist-stats.json"); opts.files.kind(candidate) == entryFile {
        return candidate, nil
      }
      return "", nil
    })
  }
  if statsPath == "" {
    return nil, nil
  }
  return browserslistAnswer(opts.files, "stats", statsPath, func() (*browserslistStats, error) {
    return browserslistReadStats(opts.files, statsPath)
  })
}

// browserslistReadStats mirrors normalizeStats + fillUsage over one file.
func browserslistReadStats(files *browserslistFiles, statsPath string) (*browserslistStats, error) {
  content, err := files.read(statsPath)
  if err != nil {
    return nil, newBrowserslistError("Can't read %s", statsPath)
  }
  root, err := browserslistParseOrderedJSON(content)
  if err != nil {
    return nil, newBrowserslistError("Can't read %s", statsPath)
  }
  switch typed := root.(type) {
  case *browserslistOrderedObject:
    if inner, has := typed.get("dataByBrowser"); has {
      root = inner
    }
  case string, bool, float64:
    // `'dataByBrowser' in stats` throws on a scalar, which only a truthy one
    // reaches.
    if polyfillJSTruthy(root) {
      return nil, newBrowserslistError("Can't read %s", statsPath)
    }
  }
  switch root.(type) {
  case string, bool, float64:
    // `typeof stats !== 'object'` reads as no statistics, and null is an object.
    return nil, nil
  }

  data := browserslistData()
  stats := &browserslistStats{usage: map[string]float64{}, nulls: map[string]bool{}}
  browsers := browserslistEntries(root)
  for _, browser := range browsers.keys {
    if browsers.values[browser] == nil {
      // `Object.keys(null)` throws.
      return nil, newBrowserslistError("Can't read %s", statsPath)
    }
    versions := browserslistEntries(browsers.values[browser])
    agent := data.data[browser]
    for _, version := range versions.keys {
      key := browser + " " + version
      // normalizeStats: a one-version stat for a one-version browser is rekeyed
      // onto the browser's canonical version.
      if len(versions.keys) == 1 && agent != nil && len(agent.versions) == 1 {
        key = browser + " " + agent.versions[0]
      }
      usage, isNumber := versions.values[version].(float64)
      stats.set(key, usage)
      // JavaScript would convert a text, but no tool writes a usage as one.
      stats.nulls[key] = !isNumber
    }
  }
  return stats, nil
}

// set mirrors an assignment to the property key, which keeps its first place.
func (s *browserslistStats) set(key string, usage float64) {
  if _, known := s.usage[key]; !known {
    s.order = append(s.order, key)
  }
  s.usage[key] = usage
}

// --- ordered JSON --------------------------------------------------------------

// browserslistOrderedObject preserves JS object key semantics for
// runtime-parsed JSON: canonical array indexes first in ascending order, then
// the remaining keys in document order.
type browserslistOrderedObject struct {
  keys   []string
  values map[string]interface{}
}

func (o *browserslistOrderedObject) get(key string) (interface{}, bool) {
  value, ok := o.values[key]
  return value, ok
}

// browserslistEntries returns what `for (key in value)` visits: the properties of
// an object or the elements of a list.
func browserslistEntries(value interface{}) *browserslistOrderedObject {
  if object, isObject := value.(*browserslistOrderedObject); isObject {
    return object
  }
  entries := &browserslistOrderedObject{values: map[string]interface{}{}}
  list, _ := value.([]interface{})
  for i, element := range list {
    key := strconv.Itoa(i)
    entries.keys = append(entries.keys, key)
    entries.values[key] = element
  }
  return entries
}

var browserslistArrayIndexPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)$`)

// browserslistParseOrderedJSON decodes JSON keeping object key order.
func browserslistParseOrderedJSON(content []byte) (interface{}, error) {
  decoder := json.NewDecoder(bytes.NewReader(content))
  decoder.UseNumber()
  value, err := browserslistDecodeOrderedValue(decoder)
  if err != nil {
    return nil, err
  }
  if _, err := decoder.Token(); err != io.EOF {
    return nil, errors.New("trailing JSON content")
  }
  return value, nil
}

func browserslistDecodeOrderedValue(decoder *json.Decoder) (interface{}, error) {
  token, err := decoder.Token()
  if err != nil {
    return nil, err
  }
  switch token {
  case json.Delim('{'):
    object := &browserslistOrderedObject{values: map[string]interface{}{}}
    for decoder.More() {
      keyToken, err := decoder.Token()
      if err != nil {
        return nil, err
      }
      value, err := browserslistDecodeOrderedValue(decoder)
      if err != nil {
        return nil, err
      }
      key := keyToken.(string)
      if _, dup := object.values[key]; !dup {
        object.keys = append(object.keys, key)
      }
      object.values[key] = value
    }
    if _, err := decoder.Token(); err != nil { // consume '}'
      return nil, err
    }
    browserslistApplyJSKeyOrder(object)
    return object, nil
  case json.Delim('['):
    array := []interface{}{}
    for decoder.More() {
      value, err := browserslistDecodeOrderedValue(decoder)
      if err != nil {
        return nil, err
      }
      array = append(array, value)
    }
    if _, err := decoder.Token(); err != nil { // consume ']'
      return nil, err
    }
    return array, nil
  }
  if number, isNumber := token.(json.Number); isNumber {
    // A number beyond the range is infinite, as in JavaScript.
    parsed, _ := number.Float64()
    return parsed, nil
  }
  return token, nil // string, bool, nil
}

// browserslistApplyJSKeyOrder reorders object keys the way JS property
// enumeration does: integer-like keys ascending before insertion-ordered
// string keys.
func browserslistApplyJSKeyOrder(object *browserslistOrderedObject) {
  var indexKeys []string
  var stringKeys []string
  for _, key := range object.keys {
    if browserslistArrayIndexPattern.MatchString(key) && len(key) <= 10 {
      indexKeys = append(indexKeys, key)
    } else {
      stringKeys = append(stringKeys, key)
    }
  }
  sort.Slice(indexKeys, func(i, j int) bool {
    return jsParseInt(indexKeys[i]) < jsParseInt(indexKeys[j])
  })
  object.keys = append(indexKeys, stringKeys...)
}
