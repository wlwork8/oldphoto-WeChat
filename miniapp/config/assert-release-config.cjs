const { readFileSync } = require("node:fs");
const { join } = require("node:path");

function fail(message) {
  // eslint-disable-next-line no-console
  console.error(`[miniapp release check] ${message}`);
  process.exit(1);
}

function extractTargetEnv(content) {
  const match = content.match(/TARGET_ENV:\s*["']([a-zA-Z_]+)["']/);
  return match ? match[1] : "";
}

function extractProductionBaseUrl(content) {
  const match = content.match(/production:\s*["']([^"']+)["']/);
  return match ? match[1] : "";
}

const targetEnvFilePath = join(__dirname, "target-env.js");
const indexFilePath = join(__dirname, "index.js");
const targetEnvContent = readFileSync(targetEnvFilePath, "utf8");
const indexContent = readFileSync(indexFilePath, "utf8");

const targetEnv = extractTargetEnv(targetEnvContent);
const productionBaseUrl = extractProductionBaseUrl(indexContent);

if (targetEnv !== "production") {
  fail(`TARGET_ENV must be "production" for release. current=${targetEnv || "empty"}`);
}

if (!productionBaseUrl) {
  fail("Cannot find production BASE_URL in miniapp/config/index.js");
}

if (!/^https:\/\//i.test(productionBaseUrl)) {
  fail(`Production BASE_URL must be HTTPS. current=${productionBaseUrl}`);
}

if (/localhost|127\.0\.0\.1/i.test(productionBaseUrl)) {
  fail(
    `Production BASE_URL must not point to localhost. current=${productionBaseUrl}`
  );
}

// eslint-disable-next-line no-console
console.log(
  `[miniapp release check] pass. TARGET_ENV=${targetEnv}, production BASE_URL=${productionBaseUrl}`
);
