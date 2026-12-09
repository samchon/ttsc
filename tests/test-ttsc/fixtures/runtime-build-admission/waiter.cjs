// A launcher-like run: it holds the termination signals for cleanup, as ttsx
// does, and then waits for the producer holding LOCK_DIR.
const { HeldTerminationSignals } = require(process.env.SIGNALS_MODULE);
const { RuntimeBuildAdmission } = require(process.env.ADMISSION_MODULE);
for (const signal of ["SIGINT", "SIGTERM"])
  HeldTerminationSignals.hold(signal, () => undefined);
const outcome = RuntimeBuildAdmission.enter(process.env.LOCK_DIR);
process.stdout.write(String(outcome));
