package unix

import _ "unsafe"

// unitLimit returns the limit that a wait gets instead of its own one, and the
// moment that names the wait. A wait without a limit keeps none.
//
//go:linkname unitLimit
func unitLimit(limit *Timespec) (*Timespec, int64) {
  if limit == nil {
    return nil, 0
  }
  held := unitHold(0, limit.Nano())
  longer := NsecToTimespec(held)
  return &longer, held
}
