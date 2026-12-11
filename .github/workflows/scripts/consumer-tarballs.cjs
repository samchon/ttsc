const path = require("node:path");

const compilerPackages = ["ttsc", `@ttsc/${process.platform}-${process.arch}`];
const directory = path.resolve(__dirname, "../../../experimental/tarballs");

// The file name produced by pnpm pack --out %s.tgz.
function consumerTarball(name) {
  return path.join(
    directory,
    `${name.replace(/^@/, "").replace("/", "-")}.tgz`,
  );
}

module.exports = { compilerPackages, consumerTarball };
