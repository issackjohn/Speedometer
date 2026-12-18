import { copyFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { generateResourcesFile } from "../../resources/shared/generate-resources.mjs";

let outDir = "dist";

export default defineConfig({
    base: "./",
    plugins: [
        {
            name: "notes-workspace-resources-manifest",
            configResolved(config) {
                outDir = resolve(config.root, config.build.outDir);
            },
            closeBundle() {
                const dexieManifest = import.meta.resolve("dexie/package.json");
                for (const name of ["LICENSE", "NOTICE"])
                    copyFileSync(new URL(name, dexieManifest), resolve(outDir, `dexie-${name}.txt`));
                generateResourcesFile(outDir);
            },
        },
    ],
    build: {
        modulePreload: { polyfill: false },
        minify: "esbuild",
        sourcemap: false,
        rollupOptions: {
            output: {
                entryFileNames: "assets/[name].js",
                chunkFileNames: "assets/[name].js",
                assetFileNames: "assets/[name].[ext]",
            },
        },
    },
});
