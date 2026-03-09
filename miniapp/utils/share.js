const DEFAULT_SHARE_PATH = "/pages/index/index";
const {
  DEFAULT_SHARE_TITLE,
  DEFAULT_SHARE_IMAGE_URL,
  pickRandomShareCard,
} = require("../config/share-image-pool");
const INVITE_QUERY_KEY = "inviteCode";
const INVITE_CODE_REGEX = /^SIYI[A-Z0-9]{4,16}$/;

function normalizeInviteCode(rawValue) {
  return String(rawValue || "")
    .trim()
    .toUpperCase();
}

function isValidInviteCode(inviteCode) {
  return INVITE_CODE_REGEX.test(normalizeInviteCode(inviteCode));
}

function readInviteCodeFromApp() {
  try {
    if (typeof getApp === "function") {
      const app = getApp();
      if (app && typeof app.getInviteCode === "function") {
        const code = normalizeInviteCode(app.getInviteCode());
        if (isValidInviteCode(code)) {
          return code;
        }
      }
    }
  } catch (_error) {
    // ignore
  }

  return "";
}

function readInviteCodeFromStorage() {
  const code = normalizeInviteCode(wx.getStorageSync("inviteCode"));
  if (isValidInviteCode(code)) {
    return code;
  }
  return "";
}

function resolveInviteCode(explicitInviteCode) {
  const explicit = normalizeInviteCode(explicitInviteCode);
  if (isValidInviteCode(explicit)) {
    return explicit;
  }

  const fromApp = readInviteCodeFromApp();
  if (fromApp) {
    return fromApp;
  }

  return readInviteCodeFromStorage();
}

function splitPathAndQuery(path) {
  const source = String(path || DEFAULT_SHARE_PATH).trim() || DEFAULT_SHARE_PATH;
  const index = source.indexOf("?");
  if (index < 0) {
    return { basePath: source, query: "" };
  }

  return {
    basePath: source.slice(0, index) || DEFAULT_SHARE_PATH,
    query: source.slice(index + 1),
  };
}

function removeInviteCodePairs(pairs) {
  const result = [];
  for (const pair of pairs) {
    const equalIndex = pair.indexOf("=");
    const key = (equalIndex >= 0 ? pair.slice(0, equalIndex) : pair).trim();
    let decodedKey = key || "";
    try {
      decodedKey = decodeURIComponent(decodedKey);
    } catch (_error) {
      decodedKey = key || "";
    }
    if (decodedKey === INVITE_QUERY_KEY) {
      continue;
    }
    if (pair.trim()) {
      result.push(pair);
    }
  }
  return result;
}

function appendInviteCodeToQuery(query, explicitInviteCode) {
  const inviteCode = resolveInviteCode(explicitInviteCode);
  if (!inviteCode) {
    return String(query || "").trim().replace(/^\?/, "");
  }

  const source = String(query || "").trim().replace(/^\?/, "");
  const pairs = source ? source.split("&").filter(Boolean) : [];
  const filtered = removeInviteCodePairs(pairs);
  filtered.push(`${INVITE_QUERY_KEY}=${encodeURIComponent(inviteCode)}`);
  return filtered.join("&");
}

function appendInviteCodeToPath(path, explicitInviteCode) {
  const { basePath, query } = splitPathAndQuery(path);
  const finalQuery = appendInviteCodeToQuery(query, explicitInviteCode);
  return finalQuery ? `${basePath}?${finalQuery}` : basePath;
}

function buildShareAppMessage(options = {}) {
  const randomCard = pickRandomShareCard();
  const title =
    typeof options.title === "string" && options.title.trim()
      ? options.title.trim()
      : randomCard.title || DEFAULT_SHARE_TITLE;
  const path = appendInviteCodeToPath(
    options.path || DEFAULT_SHARE_PATH,
    options.inviteCode
  );
  const imageUrl =
    typeof options.imageUrl === "string" && options.imageUrl.trim()
      ? options.imageUrl.trim()
      : randomCard.imageUrl || DEFAULT_SHARE_IMAGE_URL;

  return {
    title,
    path,
    imageUrl,
  };
}

function buildShareTimeline(options = {}) {
  const randomCard = pickRandomShareCard();
  const title =
    typeof options.title === "string" && options.title.trim()
      ? options.title.trim()
      : randomCard.title || DEFAULT_SHARE_TITLE;
  const query = appendInviteCodeToQuery(options.query || "", options.inviteCode);
  const imageUrl =
    typeof options.imageUrl === "string" && options.imageUrl.trim()
      ? options.imageUrl.trim()
      : randomCard.imageUrl || DEFAULT_SHARE_IMAGE_URL;

  return {
    title,
    query,
    imageUrl,
  };
}

module.exports = {
  DEFAULT_SHARE_PATH,
  DEFAULT_SHARE_TITLE,
  DEFAULT_SHARE_IMAGE_URL,
  appendInviteCodeToPath,
  appendInviteCodeToQuery,
  buildShareAppMessage,
  buildShareTimeline,
  normalizeInviteCode,
  isValidInviteCode,
};

