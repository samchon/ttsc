//go:build !windows

package windowsjunction

import "errors"

func create(string, string) error {
  return errors.New("ttsc: a directory junction needs Windows")
}
