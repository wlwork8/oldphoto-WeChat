const DEFAULT_SHARE_IMAGE_URL = "/assets/images/share.png";
const DEFAULT_SHARE_TITLE = "老照片一键高清修复，去除划痕、污渍、噪点、模糊";

// 分享的图片和标题

const SHARE_IMAGE_POOL = [
  { imageUrl: "https://img.sanjiangdai.com/share/1.jpg", title: "旧照焕新，珍贵时光清晰重现" },
  { imageUrl: "https://img.sanjiangdai.com/share/2.jpg", title: "模糊泛黄老照片，一键高清还原" },
  { imageUrl: "https://img.sanjiangdai.com/share/3.jpg", title: "老照片一键高清修复，重拾珍贵记忆" },
];

function normalizeImagePath(path) {
  const value = String(path || "").trim();
  if (!value) {
    return "";
  }
  if (!value.startsWith("/") && !/^https?:\/\//i.test(value)) {
    return "";
  }
  return value;
}

function normalizeTitle(title) {
  return String(title || "").trim();
}

function normalizeShareItem(item) {
  if (typeof item === "string") {
    const imageUrl = normalizeImagePath(item);
    if (!imageUrl) {
      return null;
    }
    return {
      imageUrl,
      title: "",
    };
  }

  if (!item || typeof item !== "object") {
    return null;
  }

  const imageUrl = normalizeImagePath(item.imageUrl || item.path || item.image);
  if (!imageUrl) {
    return null;
  }

  return {
    imageUrl,
    title: normalizeTitle(item.title),
  };
}

function buildShareCardPool(paths) {
  const source = Array.isArray(paths) ? paths : [];
  const normalized = source.map((item) => normalizeShareItem(item)).filter(Boolean);
  if (normalized.length === 0) {
    return [
      {
        imageUrl: normalizeImagePath(DEFAULT_SHARE_IMAGE_URL),
        title: "",
      },
    ];
  }

  const unique = [];
  const seen = new Set();
  for (const item of normalized) {
    const key = `${item.imageUrl}@@${item.title}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function pickRandomShareCard(customPool) {
  const pool = buildShareCardPool(customPool || SHARE_IMAGE_POOL);
  const index = Math.floor(Math.random() * pool.length);
  const selected = pool[index] || pool[0];
  return {
    imageUrl: (selected && selected.imageUrl) || normalizeImagePath(DEFAULT_SHARE_IMAGE_URL),
    title: (selected && selected.title) || "",
  };
}

module.exports = {
  DEFAULT_SHARE_IMAGE_URL,
  DEFAULT_SHARE_TITLE,
  SHARE_IMAGE_POOL,
  buildShareCardPool,
  pickRandomShareCard,
};
