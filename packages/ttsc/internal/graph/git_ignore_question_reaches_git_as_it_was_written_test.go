package graph

import (
  "io"
  "slices"
  "testing"
)

// TestGitIgnoreQuestionReachesGitAsItWasWritten verifies how a question is
// written, how the answer is read and what the Git process is given.
//
// A path may hold a line break, and a Git hook exports variables that name its
// own repository, whatever -C says. Either would yield an answer about something
// else.
//
//  1. Write a question about two paths, one with a line break, and read the same
//     paths from an answer, and none from an empty one.
//  2. Prepare the process of a question asked from inside a Git hook, and require
//     its arguments, its input and an environment without the hook's variables.
//
// @evidence contracts/testing.md#behavioral-verification The production writer, reader and process builder are called; the prepared process is inspected, never started.
// @evidence contracts/testing.md#independent-expectations Git's documented -z protocol and its repository variables are written out by hand.
// @evidence contracts/testing.md#distinguishing-cases A line break inside a path contrasts with the separator. Variables that select a repository contrast with a longer name, another letter case and the user's configuration.
// @evidence contracts/testing.md#execution-ownership In-process Go unit; no process starts.
func TestGitIgnoreQuestionReachesGitAsItWasWritten(t *testing.T) {
  newline := "/work/two\nlines.ts"
  if query := gitIgnoreQuery([]string{"/work/a.ts", newline}); query != "/work/a.ts\x00"+newline+"\x00" {
    t.Errorf("query=%q", query)
  }
  if answer := gitIgnoredAnswer("/work/a.ts\x00" + newline + "\x00"); !slices.Equal(answer, []string{"/work/a.ts", newline}) {
    t.Errorf("answer=%q", answer)
  }
  if answer := gitIgnoredAnswer(""); len(answer) != 0 {
    t.Errorf("an empty answer named %q", answer)
  }

  kept := []string{"PATH=/bin", "GIT_CONFIG_GLOBAL=/me/config", "GIT_DIRECTORY=kept"}
  hook := gitProcess([]string{"-C", "/work", "check-ignore"}, "asked", append(slices.Clone(kept),
    "GIT_DIR=.git", "Git_Work_Tree=/work", "GIT_INDEX_FILE=.git/index", "GIT_COMMON_DIR=.git", "GIT_PREFIX=src/"))
  if !slices.Equal(hook.Env, kept) {
    t.Errorf("the process inherits %q, want %q", hook.Env, kept)
  }
  if input, err := io.ReadAll(hook.Stdin); err != nil || string(input) != "asked" || !slices.Equal(hook.Args, []string{"git", "-C", "/work", "check-ignore"}) {
    t.Errorf("the process runs %q with %q: %v", hook.Args, input, err)
  }
}
