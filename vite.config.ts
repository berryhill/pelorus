import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { createPelorusAiMiddleware } from "./server/aiMiddleware";
import { createCatalogMiddleware } from "./server/catalogApi";

const CONFIG_DIR = dirname(fileURLToPath(import.meta.url));

function resolveBuildSha(): string {
  if (process.env.VITEST) return "dev";
  try {
    const out = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: CONFIG_DIR,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    }).trim();
    if (/^[0-9a-f]{7,40}$/i.test(out)) return out;
  } catch {
    // Non-git or initial commit fallback
  }
  return "dev";
}

function pelorusServerPlugin() {
  const aiMiddleware = createPelorusAiMiddleware();
  const catalogMiddleware = createCatalogMiddleware({ mode: "local", aiEnabled: true });
  return {
    name: "pelorus-local-relay",
    configureServer(server: { middlewares: { use: (fn: typeof aiMiddleware) => void } }) {
      server.middlewares.use(catalogMiddleware);
      server.middlewares.use(aiMiddleware);
    },
    configurePreviewServer(server: { middlewares: { use: (fn: typeof aiMiddleware) => void } }) {
      server.middlewares.use(catalogMiddleware);
      server.middlewares.use(aiMiddleware);
    },
  };
}

export default defineConfig({
  plugins: [react(), pelorusServerPlugin()],
  define: {
    __PELORUS_BUILD_SHA__: JSON.stringify(resolveBuildSha()),
  },
  server: {
    host: "127.0.0.1",
    port: 5175,
  },
  preview: {
    host: "127.0.0.1",
    port: 5175,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    testTimeout: 15_000,
  },
});
