// Bundles a src/*.ts module with Astro's esbuild so node:test can import it. `import.meta.glob`
// (Vite-only) is stubbed to an empty module map, which is the "no POS feed" case.
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readFile } from "node:fs/promises";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export async function loadTs(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(root, relPath)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    plugins: [
      {
        name: "stub-vite-glob",
        setup(build) {
          build.onLoad({ filter: /\.ts$/ }, async (args) => {
            const text = await readFile(args.path, "utf8");
            if (!text.includes("import.meta.glob")) return null;
            return { contents: text.replace(/import\.meta\.glob<[^>]*>\([\s\S]*?\);/g, "{};"), loader: "ts" };
          });
        },
      },
    ],
  });
  return import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text, "utf8").toString("base64"));
}
