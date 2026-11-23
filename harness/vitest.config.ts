import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// 프로젝트 vite.config.ts(vinext + cloudflare 플러그인)를 일부러 쓰지 않음.
// 라우트 핸들러를 Node에서 직접 import하고, cloudflare:workers만 가짜로 바꿔 끼운다.
const root = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  root,
  resolve: {
    alias: {
      "cloudflare:workers": fileURLToPath(
        new URL("./shims/cloudflare-workers.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["harness/unit/**/*.test.ts", "harness/integration/**/*.test.ts"],
    setupFiles: ["harness/setup.ts"],
    pool: "forks",
    restoreMocks: true,
    reporters: ["default", ["junit", { outputFile: "harness-report/unit-integration.xml" }]],
  },
});
