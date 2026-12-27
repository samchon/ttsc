package evidence

import "sync"

// checkRounds numbers the passes a resident process makes over its projects. A
// pass checks each project once, so a round ends when a project it already
// holds is checked again. The number of projects needs no bound of its own.
type checkRounds struct {
  mutex    sync.Mutex
  number   uint64
  projects map[string]struct{}
}

// evidenceRounds is the count of this process.
var evidenceRounds = &checkRounds{}

// begin enters one project's Check.
func (rounds *checkRounds) begin(project string) {
  rounds.mutex.Lock()
  defer rounds.mutex.Unlock()
  if _, held := rounds.projects[project]; held || rounds.projects == nil {
    rounds.number++
    rounds.projects = map[string]struct{}{}
  }
  rounds.projects[project] = struct{}{}
}

func (rounds *checkRounds) current() uint64 {
  rounds.mutex.Lock()
  defer rounds.mutex.Unlock()
  return rounds.number
}
