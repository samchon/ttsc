package evidence

import (
  "encoding/json"
  "io"
  "net/url"
  "os"
  "path/filepath"
  "regexp"
  "strings"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// swaggerReferencePattern finds what a `$ref` key says in JSON and in YAML: a
// double-quoted, a single-quoted or a plain value.
var swaggerReferencePattern = regexp.MustCompile(
  `\$ref["']?\s*:\s*(?:("(?:[^"\\\n]|\\.)*")|'((?:[^'\n]|'')*)'|([^\s"',\[\]{}#][^\n,]*))`,
)

// referredSwaggerInputs declares the files the configured Swagger documents
// refer to, and the files those refer to in turn.
//
// A path item can lie in another file, and an edit of that file changes the
// operations. No option names it, so the documents themselves are read here.
// Their text is searched rather than parsed: the parser is JavaScript, and a
// document that does not parse is being repaired, which is when its files must
// be watched. A reference that is no path item is declared with the rest. A
// spurious cycle is cheap and a missed one leaves a stale citation green.
func referredSwaggerInputs(root string, config graphConfig) []rule.ProjectInput {
  inputs := []rule.ProjectInput{}
  known := map[string]bool{}
  pending := []string{}
  if root == "" {
    return inputs
  }
  for _, source := range configuredSwaggerSources(enabledGraphConfig(config)) {
    if isRemoteSwaggerSource(source) {
      continue
    }
    if location := swaggerSourcePath(root, source); !known[location] {
      known[location] = true
      pending = append(pending, location)
    }
  }
  for len(pending) != 0 {
    document := pending[0]
    pending = pending[1:]
    content, ok := readBoundedRegularFile(document, swaggerDocumentLimit)
    if !ok {
      continue
    }
    for _, location := range swaggerReferredFiles(filepath.Dir(document), string(content)) {
      if known[location] {
        continue
      }
      known[location] = true
      pending = append(pending, location)
      inputs = append(inputs, rule.ProjectInput{
        Kind:    rule.ProjectInputFile,
        Pattern: location,
      })
    }
  }
  return inputs
}

// readBoundedRegularFile reads a regular file only while its size stays within
// limit, checking file mode and size before allocating and bounding the read
// itself against concurrent growth.
func readBoundedRegularFile(path string, limit int64) ([]byte, bool) {
  file, err := os.Open(path)
  if err != nil {
    return nil, false
  }
  defer func() { _ = file.Close() }()
  info, err := file.Stat()
  if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
    return nil, false
  }
  content, err := io.ReadAll(io.LimitReader(file, limit+1))
  if err != nil || int64(len(content)) > limit {
    return nil, false
  }
  return content, true
}

// swaggerReferredFiles lists the local files a document's text refers to,
// resolved against the directory that holds it.
func swaggerReferredFiles(directory string, text string) []string {
  files := []string{}
  for _, match := range swaggerReferencePattern.FindAllStringSubmatch(text, -1) {
    reference := match[3]
    switch {
    case match[1] != "":
      if json.Unmarshal([]byte(match[1]), &reference) != nil {
        continue
      }
    case match[2] != "":
      reference = strings.ReplaceAll(match[2], "''", "'")
    default:
      reference, _, _ = strings.Cut(reference, " #")
      // `{id}.yaml` is a name, and a brace nobody opened ends the mapping.
      depth := 0
      if end := strings.IndexFunc(reference, func(char rune) bool {
        switch char {
        case '{':
          depth++
        case '}':
          depth--
        }
        return depth < 0
      }); end >= 0 {
        reference = reference[:end]
      }
    }
    file, _, _ := strings.Cut(strings.TrimSpace(reference), "#")
    parsed, err := url.Parse(strings.ReplaceAll(file, `\`, "/"))
    if err != nil || parsed.Path == "" || parsed.Host != "" ||
      parsed.Scheme != "" && parsed.Scheme != "file" {
      continue
    }
    // A file URL writes a Windows drive behind a slash.
    location := parsed.Path
    if parsed.Scheme == "file" && filepath.VolumeName(filepath.FromSlash(location[1:])) != "" {
      location = location[1:]
    }
    native := filepath.FromSlash(location)
    switch {
    case filepath.IsAbs(native):
    case strings.HasPrefix(location, "/"):
      native = filepath.VolumeName(directory) + native
    default:
      native = filepath.Join(directory, native)
    }
    files = append(files, filepath.Clean(native))
  }
  return files
}
