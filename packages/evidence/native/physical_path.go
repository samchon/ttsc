package evidence

import (
  "os"
  "path/filepath"
  "strings"
)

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

// resolveLinkedPath resolves a link at any component of an absolute path.
//
// `filepath.EvalSymlinks` does this in one call and cannot be used, for the
// reason `resolveLinkedDirectory` exists at all: it returns a Windows junction
// unchanged, which is the link a package manager creates there. So the walk is
// by hand, and it asks the same resolver at every prefix.
//
// The volume is taken off first and never split. A Windows drive root and a UNC
// share are one component whose separator is part of them, and joining their
// pieces back would name a different location, which is the same hazard
// `normalizeRootPath` hand-cleans for a declared spelling. A base that is the
// share itself has nothing left to walk, and it returns unchanged rather than
// gaining the separator this walk starts from: a spelling that differs from
// the base by one character resolves to the same directory and compares as
// though it did not, so every consumer would pay the second spelling forever
// on a path with no link in it.
//
// A component whose chain outran the resolver ends the walk. Joining the rest
// onto it would produce a path the filesystem opens and every string
// comparison misses, which is the same silent failure as an unresolved leaf, one component
// further up.
func resolveLinkedPath(absolute string, inputs evidenceInputReader) (string, bool) {
  volume := filepath.VolumeName(absolute)
  rest := absolute[len(volume):]
  current := volume + string(filepath.Separator)
  walked := false
  for _, segment := range strings.Split(filepath.ToSlash(rest), "/") {
    if segment == "" {
      continue
    }
    walked = true
    resolved, settled := resolveLinkedDirectory(filepath.Join(current, segment), inputs)
    if !settled {
      return filepath.FromSlash(resolved), false
    }
    current = resolved
  }
  if !walked {
    return filepath.Clean(absolute), true
  }
  return filepath.FromSlash(current), true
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

// resolveSettledRegularFile resolves a regular file inside an already-physical
// directory without re-walking every ancestor via EvalSymlinks. Links,
// non-files, and tilde-bearing short names still expand through the filesystem.
func resolveSettledRegularFile(candidate string, inputs evidenceInputReader) (string, bool) {
  info, err := inputs.Lstat(candidate)
  if err != nil || !info.Mode().IsRegular() {
    return "", false
  }
  if !strings.Contains(filepath.Base(candidate), "~") {
    return candidate, true
  }
  return expandTypeScriptPath(candidate, inputs), true
}

// expandTypeScriptPath expands the deepest existing prefix so Windows short
// names do not reappear when EvalSymlinks cannot read an unsaved or deleted
// path, then restores the missing suffix without changing its case.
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

// canonicalTypeScriptDirectory follows every linked ancestor as the base
// resolver does. EvalSymlinks then expands native aliases such as Windows 8.3
// spelling. A host may open a long link chain while refusing EvalSymlinks of a
// descendant; in that case an ancestor's successful native expansion supplies
// the prefix and the unchanged suffix keeps the unresolved lexical path. This
// does not claim that the bounded resolver followed the entire link chain.
// A missing directory likewise keeps its existing prefix and missing suffix,
// which lets an unsaved Program source still match its base.
//
// The second answer reports that the directory exists and that both resolvers
// followed it to its end.
func canonicalTypeScriptDirectory(directory string, inputs evidenceInputReader) (string, bool) {
  current := filepath.Clean(filepath.FromSlash(directory))
  missing := []string{}
  for {
    info, err := inputs.Stat(current)
    if err == nil {
      if !info.IsDir() {
        return filepath.ToSlash(directory), false
      }
      resolved, settled := resolveLinkedPath(current, inputs)
      if !settled {
        // The bounded resolver protects declared roots, but a Program base
        // can still be reached through a longer chain the host itself opens.
        // Ask the host to resolve that full chain before falling back to the
        // declared spelling.
        resolved = current
      }
      evalOK := false
      if evaluated, err := inputs.EvalSymlinks(filepath.FromSlash(resolved)); err == nil {
        resolved = evaluated
        evalOK = true
      } else if !settled {
        // Native expansion may succeed for the base but fail below the same
        // chain. Normalize the prefix through that successful observation so
        // one Program's base and sources do not disagree only about aliases.
        prefix := filepath.Dir(current)
        suffix := []string{filepath.Base(current)}
        for {
          if evaluated, err := inputs.EvalSymlinks(prefix); err == nil {
            resolved = filepath.Join(append([]string{evaluated}, suffix...)...)
            break
          }
          parent := filepath.Dir(prefix)
          if parent == prefix {
            return filepath.ToSlash(directory), false
          }
          suffix = append([]string{filepath.Base(prefix)}, suffix...)
          prefix = parent
        }
      }
      parts := append([]string{filepath.FromSlash(resolved)}, missing...)
      return filepath.ToSlash(filepath.Join(parts...)), settled && evalOK && len(missing) == 0
    }
    if !os.IsNotExist(err) {
      return filepath.ToSlash(directory), false
    }
    // A broken link is present but does not name a directory. Do not treat it
    // as a missing segment that can be placed below another physical parent.
    if _, linkErr := inputs.Lstat(current); linkErr == nil || !os.IsNotExist(linkErr) {
      return filepath.ToSlash(directory), false
    }
    parent := filepath.Dir(current)
    if parent == current {
      return filepath.ToSlash(directory), false
    }
    missing = append([]string{filepath.Base(current)}, missing...)
    current = parent
  }
}
