package configevaluations

import "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"

func shareWitness(physical string) string { return finalpath.Share(physical) }
