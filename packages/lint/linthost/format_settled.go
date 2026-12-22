package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "fmt"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "sync"

  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
)

// settledFormat identifies a text that the format rules left unchanged, by
// everything that decides it: the file name, the rules with their options and
// the text.
type settledFormat [sha256.Size]byte

// settledFormatsLimit bounds the texts the editor daemon remembers.
const settledFormatsLimit = 4096

// settledFormats remembers settled texts, so that formatting one again needs
// neither a parse nor a walk (samchon/ttsc#2616). A nil store remembers nothing.
type settledFormats struct {
  // path is the file of a command's store. The daemon's store has none.
  path string
  // host opens the file. Another build of the rules writes another one, and
  // what it settled does not count.
  host settledFormat

  mu sync.Mutex
  // stored holds what the file held. met holds the texts this process asked for
  // and found settled, which is all that the next command needs.
  stored, met map[settledFormat]struct{}
}

func newSettledFormats() *settledFormats {
  return &settledFormats{stored: map[settledFormat]struct{}{}, met: map[settledFormat]struct{}{}}
}

// openSettledFormats reads the store of the project whose config is at
// location. It returns nil when no installation can hold one. A file that is
// damaged or was written by another build counts as empty.
func openSettledFormats(location string) *settledFormats {
  executable, err := os.Executable()
  if err != nil {
    return nil
  }
  build, err := os.Stat(executable)
  if err != nil {
    return nil
  }
  directory := configloaderscratch.InstallationTemp(location)
  if directory == "" {
    return nil
  }
  project := sha256.Sum256([]byte(location))
  s := newSettledFormats()
  s.path = filepath.Join(directory, "format-"+hex.EncodeToString(project[:16]))
  s.host = sha256.Sum256(fmt.Appendf(nil, "%s\x00%d\x00%d", executable, build.Size(), build.ModTime().UnixNano()))
  body, err := os.ReadFile(s.path)
  if err != nil || len(body)%sha256.Size != 0 || !bytes.HasPrefix(body, s.host[:]) {
    return s
  }
  for text := range slices.Chunk(body[sha256.Size:], sha256.Size) {
    s.stored[settledFormat(text)] = struct{}{}
  }
  return s
}

// holds reports whether text is known to be settled.
func (s *settledFormats) holds(text settledFormat) bool {
  if s == nil {
    return false
  }
  s.mu.Lock()
  defer s.mu.Unlock()
  if _, ok := s.stored[text]; ok {
    s.met[text] = struct{}{}
  }
  _, ok := s.met[text]
  return ok
}

func (s *settledFormats) add(text settledFormat) {
  if s == nil {
    return
  }
  s.mu.Lock()
  defer s.mu.Unlock()
  if s.path == "" && len(s.met) >= settledFormatsLimit {
    clear(s.met)
  }
  s.met[text] = struct{}{}
}

// save writes the texts this command met, unless the file holds exactly them.
// A file that cannot be written only costs the next command its parses.
func (s *settledFormats) save() {
  if s == nil || s.path == "" || maps.Equal(s.stored, s.met) {
    return
  }
  body := make([]byte, 0, (len(s.met)+1)*sha256.Size)
  body = append(body, s.host[:]...)
  for text := range s.met {
    body = append(body, text[:]...)
  }
  _ = atomicWriteIncrementalFile(s.path, body)
}

// settledFormatOf identifies text as the content of the file called name.
func (f fileFormatter) settledFormatOf(name, text string) settledFormat {
  digest := sha256.New()
  // The length keeps two neighboring parts from reading as one.
  part := func(value string) { fmt.Fprintf(digest, "%d:%s", len(value), value) }
  part(name)
  if resolved, _ := resolveRulesSharedOf(f.engine.config, name, f.cycle); !resolved.Ignored && !resolved.OutOfScope {
    for _, rule := range slices.Sorted(maps.Keys(resolved.Rules)) {
      if isRegisteredFormatRule(rule) && resolved.ruleSeverity(rule) != SeverityOff {
        part(rule)
        part(string(resolved.RuleOptions(rule)))
      }
    }
  }
  part("")
  part(text)
  return settledFormat(digest.Sum(nil))
}
