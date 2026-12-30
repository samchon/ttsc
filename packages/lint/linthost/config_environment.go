package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "regexp"
  "runtime"
  "slices"
  "strings"
)

// configEnvironment is what the evaluation of a config asked the environment
// (samchon/ttsc#3906). config_evaluation.cjs records it, and the zero value
// stands for a config that asked nothing.
//
// It names variables and no values. The process that keeps an evaluation
// answers the question from its own environment and stores the digest of the
// answer. A record holds for each process that answers alike.
type configEnvironment struct {
  // Reads are the variables that were asked for by name, set or not.
  Reads []string `json:"reads"`
  // Listing is there when the evaluation asked for the names that are set.
  Listing *configEnvironmentListing `json:"listing,omitempty"`
  // Digest belongs to a stored record. The answer of an evaluator has none.
  Digest string `json:"digest,omitempty"`
}

type configEnvironmentListing struct {
  // Values tells that the evaluation read each listed variable too.
  Values bool `json:"values"`
  // Unlisted matches the names that differ between two processes that should
  // share a config, such as the script that a package manager runs.
  Unlisted string `json:"unlisted"`
}

// validUnlisted validates e and compiles its unlisted-variable regex once.
func (e *configEnvironment) validUnlisted() (*regexp.Regexp, bool) {
  if e == nil || e.Reads == nil || slices.Contains(e.Reads, "") {
    return nil, false
  }
  if e.Listing == nil {
    return nil, true
  }
  if e.Listing.Unlisted == "" {
    return nil, false
  }
  unlisted, err := regexp.Compile(e.Listing.Unlisted)
  if err != nil {
    return nil, false
  }
  return unlisted, true
}

// valid reports whether a decoded question is complete and can be answered.
func (e *configEnvironment) valid() bool {
  _, ok := e.validUnlisted()
  return ok
}

// recorded returns the question with the digest that this process answers it by.
func (e configEnvironment) recorded() configEnvironment {
  if e.Reads == nil {
    e.Reads = []string{}
  }
  e.Digest = e.digest(os.Environ(), runtime.GOOS == "windows")
  return e
}

// current reports whether this process answers a stored question as the one
// that stored it did.
func (e *configEnvironment) current() bool {
  unlisted, ok := e.validUnlisted()
  if !ok || e.Digest == "" {
    return false
  }
  return e.Digest == e.digestWith(os.Environ(), runtime.GOOS == "windows", unlisted)
}

// digest answers a valid question from an environment of `name=value` entries.
// Letter case is no part of a name on Windows, which foldCase tells.
//
// digestConfigEnvironment in src/internal/configEnvironment.ts writes the same
// bytes, because the plugin factory stores records for this host. Each name in
// turn is followed by NUL, which neither a name nor a value can hold. Then a
// read adds `=` and the value, when there is one, and a listing that reads
// values adds the value, both closed by another NUL.
func (e configEnvironment) digest(environ []string, foldCase bool) string {
  return e.digestWith(environ, foldCase, nil)
}

func (e configEnvironment) digestWith(environ []string, foldCase bool, unlisted *regexp.Regexp) string {
  named := func(name string) string {
    if foldCase {
      return strings.ToUpper(name)
    }
    return name
  }
  values := make(map[string]string, len(environ))
  for _, entry := range environ {
    // Windows keeps the folder of each drive under a name that starts with `=`.
    name, value, found := strings.Cut(entry, "=")
    if !found || name == "" {
      continue
    }
    name = named(name)
    if _, repeated := values[name]; !repeated {
      values[name] = value
    }
  }
  hash := sha256.New()
  reads := make([]string, len(e.Reads))
  for index, name := range e.Reads {
    reads[index] = named(name)
  }
  slices.Sort(reads)
  for _, name := range slices.Compact(reads) {
    hash.Write([]byte(name + "\x00"))
    if value, set := values[name]; set {
      hash.Write([]byte("=" + value))
    }
    hash.Write([]byte{0})
  }
  if e.Listing != nil {
    if unlisted == nil {
      unlisted = regexp.MustCompile(e.Listing.Unlisted)
    }
    var names []string
    for name := range values {
      if !unlisted.MatchString(name) {
        names = append(names, name)
      }
    }
    slices.Sort(names)
    for _, name := range names {
      hash.Write([]byte(name + "\x00"))
      if e.Listing.Values {
        hash.Write([]byte(values[name] + "\x00"))
      }
    }
  }
  return hex.EncodeToString(hash.Sum(nil))
}

// publish makes the variables that the config asked for by name inputs of every
// check this process publishes, as the reads of a rule are.
//
// The names behind a listing are not published. A consumer compares names, and a
// check result would have to hold every variable of the user with its value.
func (e configEnvironment) publish() {
  for _, name := range e.Reads {
    lintGetenv(name)
  }
}
