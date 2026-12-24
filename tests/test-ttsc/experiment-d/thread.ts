import { Worker, isMainThread } from "node:worker_threads";

const code: number = 7;
if (isMainThread) new Worker(new URL(import.meta.url));
else process.exit(code);
