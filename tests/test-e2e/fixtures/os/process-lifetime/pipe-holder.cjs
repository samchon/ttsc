const fs = require("node:fs");
// The hold is the milliseconds after the parent's EOF, or a file to wait for.
const [adapter, identity, ended, hold] = process.argv.slice(2);
if (adapter === "graph") console.log(process.execPath, process.pid);
else if (adapter === "resident") fs.writeFileSync(identity, String(process.pid) + "\n");
else throw new Error(`Unknown authored pipe adapter: ${adapter}`);
const duration = adapter === "graph" ? 0 : Number(hold);
const over = () => {
  if (adapter === "graph") return !fs.existsSync(identity);
  return fs.existsSync(ended) && (!Number.isNaN(duration) || fs.existsSync(hold));
};
const timer = setInterval(() => {
  if (over()) {
    clearInterval(timer);
    setTimeout(() => process.exit(0), duration || 0);
  }
}, 10);
