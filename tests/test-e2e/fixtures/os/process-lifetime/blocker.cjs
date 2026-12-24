const [started] = process.argv.slice(2);
if (started !== undefined) require("node:fs").writeFileSync(started, "started");
setTimeout(() => {}, 3000);
