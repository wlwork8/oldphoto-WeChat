const { BASE_URL } = require("../config/index");

function getBaseOrigin() {
  return String(BASE_URL || "").replace(/\/v1\/?$/i, "");
}

function isHttpUrl(url) {
  return /^https?:\/\//i.test(url);
}

function normalizeMediaUrl(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value || value === "null" || value === "undefined") {
    return "";
  }

  const baseOrigin = getBaseOrigin();
  if (!baseOrigin) {
    return value;
  }

  if (value.startsWith("//")) {
    return `https:${value}`;
  }

  if (value.startsWith("/")) {
    return `${baseOrigin}${value}`;
  }

  if (isHttpUrl(value)) {
    const replacedLocalhost = value.replace(
      /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?/i,
      baseOrigin
    );
    return replacedLocalhost.replace(/^http:\/\//i, "https://");
  }

  const normalizedPath = value.replace(/^\/+/, "");
  if (
    normalizedPath.startsWith("uploads/") ||
    normalizedPath.startsWith("local/") ||
    normalizedPath.startsWith("restored/")
  ) {
    if (normalizedPath.startsWith("uploads/")) {
      return `${baseOrigin}/${normalizedPath}`;
    }
    return `${baseOrigin}/uploads/${normalizedPath}`;
  }

  return value;
}

module.exports = {
  normalizeMediaUrl,
};
