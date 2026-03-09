const { TARGET_ENV } = require("../config/index");

function shouldLogVerbose() {
  return TARGET_ENV !== "production";
}

function info(...args) {
  if (!shouldLogVerbose()) {
    return;
  }
  // eslint-disable-next-line no-console
  console.info(...args);
}

function warn(...args) {
  if (!shouldLogVerbose()) {
    return;
  }
  // eslint-disable-next-line no-console
  console.warn(...args);
}

module.exports = {
  shouldLogVerbose,
  info,
  warn,
};
