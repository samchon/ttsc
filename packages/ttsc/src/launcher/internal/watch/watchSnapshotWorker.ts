import { workerData } from "node:worker_threads";

import { WatchFileSnapshot } from "./WatchFileSnapshot";

WatchFileSnapshot.assist(workerData as WatchFileSnapshot.Work);
