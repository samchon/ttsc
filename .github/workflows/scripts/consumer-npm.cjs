const { execFileSync, spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");

// Generated SDKs run npm outside the pnpm workspace. Serve the same packed
// compiler there, including its native binary, before the version reaches npm.
async function main(command, args) {
  const directory = path.resolve(__dirname, "../../../experimental/tarballs");
  const packages = ["ttsc", `@ttsc/${process.platform}-${process.arch}`].map(
    (name) => {
      const file = path.join(
        directory,
        `${name.replace(/^@/, "").replace("/", "-")}.tgz`,
      );
      const manifest = JSON.parse(
        execFileSync("tar", ["-xOf", file, "package/package.json"], {
          encoding: "utf8",
        }),
      );
      if (manifest.name !== name)
        throw new Error(`Expected ${name} in ${file}, found ${manifest.name}.`);
      const tarball = readFileSync(file);
      return {
        manifest,
        tarball,
        integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
      };
    },
  );
  const served = new Set();
  let origin;
  const server = createServer((request, response) => {
    let url;
    let pathname;
    try {
      url = new URL(request.url, origin);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      !(request.method === "POST" && pathname.startsWith("/-/npm/v1/security/"))
    ) {
      response.writeHead(405).end();
      return;
    }
    for (const { manifest, tarball, integrity } of packages) {
      const name = `/${manifest.name}`;
      const archive = `${name}/-/package.tgz`;
      if (pathname === archive) {
        if (request.method === "GET")
          response.once("finish", () => served.add(manifest.name));
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": tarball.length,
        });
        response.end(request.method === "HEAD" ? undefined : tarball);
        return;
      }
      if (pathname === name || pathname === `${name}/${manifest.version}`) {
        const version = {
          ...manifest,
          dist: { tarball: origin + archive, integrity },
        };
        const metadata =
          pathname === name
            ? {
                name: manifest.name,
                "dist-tags": { latest: manifest.version },
                versions: { [manifest.version]: version },
              }
            : version;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          request.method === "HEAD" ? undefined : JSON.stringify(metadata),
        );
        return;
      }
    }
    const upstream = new URL("https://registry.npmjs.org");
    upstream.pathname = url.pathname;
    upstream.search = url.search;
    response.writeHead(307, { location: upstream.href }).end();
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const env = { ...process.env, npm_config_registry: origin };
    if (/^\d+\.\d+\.\d+-next\.\d+$/.test(packages[0].manifest.version))
      env.npm_config_legacy_peer_deps = "true";
    const [code, signal] = await once(
      spawn(command, args, { env, stdio: "inherit" }),
      "exit",
    );
    if (signal) throw new Error(`${command} terminated with ${signal}.`);
    if (code !== 0) {
      process.exitCode = code;
      return;
    }
    for (const { manifest } of packages)
      if (!served.has(manifest.name))
        throw new Error(`npm did not download the packed ${manifest.name}.`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const [command, ...args] = process.argv.slice(2);
main(command, args).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
