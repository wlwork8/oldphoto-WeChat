const { TARGET_ENV } = require("./target-env");

const ALLOWED_TARGET_ENVS = ["development", "staging", "production"];

if (!ALLOWED_TARGET_ENVS.includes(TARGET_ENV)) {
  throw new Error(
    `Invalid TARGET_ENV: ${String(
      TARGET_ENV
    )}. Allowed values: development | staging | production`
  );
}

const BASE_URL_MAP = {
  development: "http://127.0.0.1:3000/v1",
  staging: "https://oldphoto.sanjiangdai.com/v1",
  production: "https://oldphoto.sanjiangdai.com/v1",
};

const BASE_URL = BASE_URL_MAP[TARGET_ENV];
const OFFICIAL_ACCOUNT_USERNAME_MAP = {
  development: "",
  staging: "",
  production: "",
};
const OFFICIAL_ACCOUNT_USERNAME = String(
  OFFICIAL_ACCOUNT_USERNAME_MAP[TARGET_ENV] || ""
).trim();

if (!BASE_URL) {
  throw new Error(`Invalid TARGET_ENV: ${TARGET_ENV}`);
}

if (
  (TARGET_ENV === "staging" || TARGET_ENV === "production") &&
  !/^https:\/\//i.test(BASE_URL)
) {
  throw new Error(
    `BASE_URL must use HTTPS in ${TARGET_ENV}. current=${BASE_URL}`
  );
}

module.exports = {
  TARGET_ENV,
  BASE_URL,
  OFFICIAL_ACCOUNT_USERNAME,
};
