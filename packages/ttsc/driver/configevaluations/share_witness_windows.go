package configevaluations

import "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"

func physicalPathWitness(physical string) string { return finalpath.Share(physical) }
