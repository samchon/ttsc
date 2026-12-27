import { installPlaygroundDependencies } from "../../../../packages/playground/src/npm/installPlaygroundDependencies";
import type { IPlaygroundDependencyInstallOptions } from "../../../../packages/playground/src/structures/IPlaygroundDependencyInstallOptions";
import { createTarball } from "./tarball";

/** Minimal fixture package archive accepted by the browser npm installer. */
export function createNpmFixtureTarball(
  packageJson: Record<string, unknown> = {
    name: "fixture",
    version: "1.0.0",
  },
): ArrayBuffer {
  return createTarball([
    {
      body: JSON.stringify(packageJson),
      path: "package/package.json",
    },
    {
      body: "module.exports = true;\n",
      path: "package/index.js",
    },
    {
      body: "export declare const value: true;\n",
      path: "package/index.d.ts",
    },
  ]);
}

/** A registry of packages by version and manifest; anything else is a 404. */
export function createRegistry(
  packages: Record<string, Record<string, Record<string, unknown>>>,
): (url: string) => Response {
  const responses = new Map<string, () => Response>();
  for (const [name, manifests] of Object.entries(packages)) {
    const versions: Record<string, unknown> = {};
    for (const [version, manifest] of Object.entries(manifests)) {
      const tarball = `https://tar.invalid/${name}-${version}.tgz`;
      const bytes = createNpmFixtureTarball({ name, version, ...manifest });
      versions[version] = { name, version, dist: { tarball } };
      responses.set(tarball, () => new Response(bytes));
    }
    responses.set(`https://registry.npmjs.org/${name}`, () =>
      Response.json({ name, versions }),
    );
  }
  return (url) => responses.get(url)?.() ?? new Response(null, { status: 404 });
}

/** Install one package through controlled registry metadata and tarball bytes. */
export function installNpmFixture(input: {
  dist?: {
    integrity?: string;
    shasum?: string;
    tarball?: string;
  };
  options?: Omit<IPlaygroundDependencyInstallOptions, "fetch">;
  packageName?: string;
  responseHeaders?: HeadersInit;
  tarball: ArrayBuffer;
}): ReturnType<typeof installPlaygroundDependencies> {
  const packageName = input.packageName ?? "fixture";
  const tarballUrl =
    input.dist?.tarball ?? `https://tar.invalid/${packageName}.tgz`;
  return installPlaygroundDependencies([packageName], {
    ...input.options,
    fetch: async (url) => {
      if (url.startsWith("https://registry.npmjs.org/")) {
        return Response.json({
          name: packageName,
          "dist-tags": { latest: "1.0.0" },
          versions: {
            "1.0.0": {
              name: packageName,
              version: "1.0.0",
              dist: {
                ...input.dist,
                tarball: tarballUrl,
              },
            },
          },
        });
      }
      if (url === tarballUrl) {
        return new Response(input.tarball, {
          headers: input.responseHeaders,
        });
      }
      return new Response(null, { status: 404 });
    },
  });
}
