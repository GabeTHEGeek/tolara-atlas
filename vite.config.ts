import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { intelligenceApi } from "./server/api/intelligencePlugin";
import { agentApi } from "./server/agent/agentPlugin";
import { realtimeApi } from "./server/agent/realtimePlugin";
import { contactsApi } from "./server/contacts/contactsPlugin";
import { scoresApi } from "./server/match/scoresPlugin";
import { seoPages } from "./server/seo/vitePlugin";
import { engSeoPages } from "./server/seo/engSeoPlugin";

// The agent's API key is read from .env by the server-side plugin below
// (process.env, never import.meta.env) so it stays out of the bundle.
import { config as loadDotenv } from "dotenv";
loadDotenv();

// The public address of the built site. Search pages, the sitemap and social
// cards point here, and the app is built to be served from its path
// (GitHub Pages serves this repo under /tolara-atlas/). Override with
// SITE_URL=https://your.domain when hosting elsewhere.
const SITE_URL = (process.env.SITE_URL ?? "https://gabethegeek.github.io/tolara-atlas").replace(/\/$/, "");
// Google Analytics, set only by the GitHub Pages build (pages.yml), so local
// builds and the dev server never send anything.
const GA_ID = process.env.VITE_GA_ID ?? null;

export default defineConfig(({ command }) => ({
  // The public site address, for share links (src/share.ts).
  define: { __SITE_URL__: JSON.stringify(SITE_URL) },
  base: command === "build" ? `${new URL(SITE_URL + "/").pathname}` : "/",
  // Two entries: the PM board at / and "Tolara Scout: Engineering" at /eng/
  // (phase 5). eng/index.html keeps its own URL path in the build output.
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        eng: path.resolve(__dirname, "eng", "index.html"),
      },
    },
  },
  plugins: [react(), intelligenceApi(), agentApi(), realtimeApi(), contactsApi(), scoresApi(), seoPages(SITE_URL, GA_ID), engSeoPages(SITE_URL)],
}));
