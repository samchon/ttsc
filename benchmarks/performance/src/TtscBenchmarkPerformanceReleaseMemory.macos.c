// Writes the memory of every process of this user, one table after another.
//
// `ps` counts the pages that a process has already returned until the system
// takes them for another one. The physical footprint does not count them, and
// the system tells it without more rights only through this library.
//
// A line has the identifier, the identifier of the parent, the physical
// footprint in bytes and the start in microseconds. A dot ends a table.

#include <libproc.h>
#include <stdio.h>
#include <sys/resource.h>
#include <unistd.h>

int main(void) {
  // The largest identifier of the system is 99,999.
  static pid_t processes[100000];
  for (;;) {
    int count = proc_listallpids(processes, sizeof processes);
    if (count <= 0) return 1;
    for (int index = 0; index < count; ++index) {
      struct proc_bsdinfo process;
      struct rusage_info_v0 usage;
      pid_t identifier = processes[index];
      // Neither answers for an ended process or one of another user.
      if (proc_pidinfo(identifier, PROC_PIDTBSDINFO, 0, &process,
                       sizeof process) != sizeof process ||
          proc_pid_rusage(identifier, RUSAGE_INFO_V0,
                          (rusage_info_t *)&usage) != 0)
        continue;
      printf("%d %u %llu %llu\n", identifier, process.pbi_ppid,
             (unsigned long long)usage.ri_phys_footprint,
             (unsigned long long)process.pbi_start_tvsec * 1000000 +
                 process.pbi_start_tvusec);
    }
    puts(".");
    if (fflush(stdout) != 0) return 0;
    usleep(20000);
  }
}
