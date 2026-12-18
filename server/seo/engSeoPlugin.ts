/**
 * server/seo/engSeoPlugin.ts
 * The eng family's SEO pages, written at build time from public/data/eng —
 * the build-time export under the December 2026 delivery decision (the
 * data never enters git). Absent eng data (a failed asset fetch or export
 * in pages.yml) means no eng pages, logged, and the PM build proceeds
 * untouched.
 */

import fs from "node:fs";
import path from "node:path";
import type { Plugin, ResolvedConfig } from "vite";
import { generateEngSeo, type EngSeoOutput } from "./generateEng.js";
import type { EngCityChunk, EngMapData, EngRemoteChunk } from "../../src/eng/types.js";

export function engSeoPages(siteUrl: string): Plugin {
  let config: ResolvedConfig;

  const generate = (): EngSeoOutput | null => {
    const engDir = path.join(config.publicDir, "data", "eng");
    const mapPath = path.join(engDir, "map-data.json");
    if (!fs.existsSync(mapPath)) {
      config.logger.warn("[seo:eng] public/data/eng is missing; no eng pages this deploy.");
      return null;
    }
    const mapData = JSON.parse(fs.readFileSync(mapPath, "utf8")) as EngMapData;
    const citiesDir = path.join(engDir, "cities");
    const cityChunks: EngCityChunk[] = [];
    for (const file of fs.existsSync(citiesDir) ? fs.readdirSync(citiesDir) : []) {
      if (!file.endsWith(".json")) continue;
      cityChunks.push(JSON.parse(fs.readFileSync(path.join(citiesDir, file), "utf8")) as EngCityChunk);
    }
    const remotePath = path.join(engDir, "companies-remote.json");
    const remoteChunk = fs.existsSync(remotePath)
      ? (JSON.parse(fs.readFileSync(remotePath, "utf8")) as EngRemoteChunk)
      : null;
    return generateEngSeo({ siteUrl, mapData, cityChunks, remoteChunk });
  };

  return {
    name: "tolara-eng-seo-pages",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    closeBundle() {
      const out = generate();
      if (!out) return;
      const outDir = path.resolve(config.root, config.build.outDir);
      for (const [rel, contents] of out.files) {
        const target = path.join(outDir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, contents);
      }
      config.logger.info(`[seo:eng] wrote ${out.pageCount} eng pages and eng/sitemap.xml`);
    },
  };
}
