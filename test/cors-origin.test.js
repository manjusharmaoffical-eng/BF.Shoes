import test from "node:test";
import assert from "node:assert/strict";
import { getAllowedOrigins } from "../src/cors-origins.js";

test("production CORS includes exact configured, deployment and project production origins", () => {
  const origins = getAllowedOrigins({
    ADMIN_ORIGIN: "https://www.bfshoes.online,https://bfshoes.online",
    VERCEL_URL: "bf-shoes-deployment.vercel.app",
    VERCEL_BRANCH_URL: "bf-shoes-git-main.vercel.app",
    VERCEL_PROJECT_PRODUCTION_URL: "bf-shoes.vercel.app",
    VERCEL_ENV: "production"
  });
  assert.deepEqual([...origins].sort(), [
    "https://bf-shoes.vercel.app",
    "https://bf-shoes-deployment.vercel.app",
    "https://bf-shoes-git-main.vercel.app",
    "https://bfshoes.online",
    "https://www.bfshoes.online"
  ].sort());
});

test("preview CORS never inherits the stable production project hostname", () => {
  const origins = getAllowedOrigins({
    VERCEL_URL: "bf-shoes-preview.vercel.app",
    VERCEL_BRANCH_URL: "bf-shoes-git-feature.vercel.app",
    VERCEL_PROJECT_PRODUCTION_URL: "bf-shoes.vercel.app",
    VERCEL_ENV: "preview"
  });
  assert.deepEqual([...origins].sort(), [
    "https://bf-shoes-git-feature.vercel.app",
    "https://bf-shoes-preview.vercel.app"
  ].sort());
});

test("CORS does not add a wildcard Vercel origin", () => {
  const origins = getAllowedOrigins({
    VERCEL_URL: "bf-shoes-preview.vercel.app",
    VERCEL_ENV: "preview"
  });
  assert.equal(origins.has("https://*.vercel.app"), false);
});
