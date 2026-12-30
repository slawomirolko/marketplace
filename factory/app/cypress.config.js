import { defineConfig } from "cypress";

const DEFAULT_VIEWER_PORT = 7340;

export default defineConfig({
  e2e: {
    baseUrl: process.env.CYPRESS_BASE_URL ?? `http://127.0.0.1:${process.env.FACTORY_VIEWER_PORT ?? DEFAULT_VIEWER_PORT}`,
    supportFile: "cypress/support/e2e.js",
    video: false,
    screenshotOnRunFailure: true,
    screenshotsFolder: "cypress/screenshots",
    videosFolder: "cypress/videos",
  },
});
