import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  functions: {
    worker: {
      name: "workers-rust",
      source: "./dist",
      bundler: "none",
    },
  },
});
