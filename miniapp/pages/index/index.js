let apiModule = null;

const { getNavMetrics, getFooterMetrics } = require("../../utils/nav");
const { OFFICIAL_ACCOUNT_USERNAME } = require("../../config/index");
const {
  DEFAULT_SHARE_IMAGE_URL,
  SHARE_IMAGE_POOL,
  buildShareCardPool,
  pickRandomShareCard,
} = require("../../config/share-image-pool");
const {
  buildShareAppMessage,
  buildShareTimeline,
  DEFAULT_SHARE_TITLE,
} = require("../../utils/share");
const {
  formatFenToYuanText,
  getWxErrorMessage,
  trimForModal,
} = require("../../utils/feedback");
const logger = require("../../utils/logger");
const { createPerfTrace } = require("../../utils/perf");
const {
  requestPayment,
  createOrderCompat,
  markTaskUnlockedCompat,
} = require("../../utils/payment");
const DEFAULT_MODE = "restore_color_scratch";
const POLL_INTERVAL_MS = 1000;
const MAX_POLL_COUNT = 180;
const LARGE_IMAGE_THRESHOLD_BYTES = 900 * 1024;
const COMPRESS_QUALITY = 78;
const HD_UNLOCK_ORDER_CACHE_TTL_MS = 10 * 60 * 1000;
const DUPLICATE_UPLOAD_TRIGGER_WINDOW_MS = 500;
const DEFAULT_SHARE_PATH = "/pages/index/index";
const DEFAULT_OFFICIAL_PUBLISH_TITLE = "一键修复老照片，重拾珍贵记忆。";
const DEFAULT_OFFICIAL_PUBLISH_CONTENT = [
  "一键修复老照片，重拾珍贵记忆。",
  "点击下方蓝色入口即可一键修复老照片",
  "👇👇👇👇👇👇👇👇",
].join("\n");
const DEFAULT_OFFICIAL_PUBLISH_PATH = "pages/index/index";
const INVITE_CODE_REGEX = /^SIYI[A-Z0-9]{4,16}$/;
const HD_UNLOCK_PRODUCT_CODE = "pack_hd_9_9";
const MODAL_PROGRESS_STAGE_CONFIG = {
  preparing: {
    floor: 8,
    ceiling: 18,
    expectedMs: 3000,
  },
  uploading: {
    floor: 18,
    ceiling: 30,
    expectedMs: 8000,
  },
  moderating: {
    floor: 30,
    ceiling: 40,
    expectedMs: 6000,
  },
  queued: {
    floor: 40,
    ceiling: 58,
    expectedMs: 20000,
  },
  running: {
    floor: 58,
    ceiling: 92,
    expectedMs: 45000,
  },
  finalizing: {
    floor: 92,
    ceiling: 99,
    expectedMs: 5000,
  },
};

function getApi() {
  if (!apiModule) {
    apiModule = require("../../utils/api");
  }
  return apiModule;
}

const TOOL_DEFS = [
  {
    mode: "restore_color_scratch",
    name: "数码修复",
    desc: "去划痕，模糊，噪点；高清上色，现代数码感",
    iconPath: "/assets/icons/tool-digital.svg",
    accent: "purple",
    pro: false,
  },
  {
    mode: "scratch_only",
    name: "胶片修复",
    desc: "去划痕、污渍，噪点；复古上色，保留老胶片质感",
    iconPath: "/assets/icons/tool-restore.svg",
    accent: "teal",
    pro: false,
  },
  {
    mode: "colorize_only",
    name: "黑白上色",
    desc: "为黑白老照片智能山色，保持照片真实彩色胶片质感",
    iconPath: "/assets/icons/tool-colorize.svg",
    accent: "orange",
    pro: false,
  },
  {
    mode: "restore_only",
    name: "增强清晰度",
    desc: "提升人物、风景等照片的细节清晰度",
    iconPath: "/assets/icons/tool-enhance.svg",
    accent: "blue",
    pro: false,
  },
];

function normalizeImagePath(path, fallback = "") {
  const value = String(path || "").trim();
  if (value.startsWith("/") || /^https?:\/\//i.test(value)) {
    return value;
  }
  return fallback;
}

function normalizeSharePath(path, fallback) {
  const value = String(path || "").trim();
  if (value.startsWith("/pages/")) {
    return value;
  }
  return fallback;
}

function normalizeOfficialPublishPath(path, fallback) {
  const value = String(path || "").trim();
  if (value.startsWith("pages/")) {
    return value;
  }
  if (value.startsWith("/pages/")) {
    return value.slice(1);
  }
  return fallback;
}

function normalizeTextPool(value, fallbackText) {
  const source = Array.isArray(value) ? value : [];
  const output = [];
  const seen = new Set();
  for (const item of source) {
    const normalized = String(item || "").trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    output.push(normalized);
  }
  if (output.length > 0) {
    return output;
  }
  return [String(fallbackText || "").trim() || DEFAULT_OFFICIAL_PUBLISH_CONTENT];
}

function buildDefaultShareRuntimeConfig() {
  return {
    defaultShareTitle: DEFAULT_SHARE_TITLE,
    defaultShareImageUrl: DEFAULT_SHARE_IMAGE_URL,
    sharePath: DEFAULT_SHARE_PATH,
    shareImagePool: buildShareCardPool(SHARE_IMAGE_POOL),
    officialPublishTitle: DEFAULT_OFFICIAL_PUBLISH_TITLE,
    officialPublishContent: DEFAULT_OFFICIAL_PUBLISH_CONTENT,
    officialPublishContentPool: [DEFAULT_OFFICIAL_PUBLISH_CONTENT],
    officialPublishPath: DEFAULT_OFFICIAL_PUBLISH_PATH,
  };
}

function normalizeShareRuntimeConfig(rawConfig, fallbackConfig) {
  const defaults = fallbackConfig || buildDefaultShareRuntimeConfig();
  const source = rawConfig && typeof rawConfig === "object" ? rawConfig : {};
  const defaultShareImageUrl = normalizeImagePath(
    source.defaultShareImageUrl,
    defaults.defaultShareImageUrl
  );
  const shareImagePool = Array.isArray(source.shareImagePool)
    ? buildShareCardPool(source.shareImagePool)
    : defaults.shareImagePool;
  const safeShareImagePool =
    Array.isArray(shareImagePool) && shareImagePool.length > 0 ? shareImagePool : defaults.shareImagePool;
  const officialPublishContent =
    (typeof source.officialPublishContent === "string" &&
      source.officialPublishContent.trim()) ||
    defaults.officialPublishContent;
  const officialPublishContentPool = normalizeTextPool(
    source.officialPublishContentPool,
    officialPublishContent
  );

  return {
    defaultShareTitle:
      (typeof source.defaultShareTitle === "string" && source.defaultShareTitle.trim()) ||
      defaults.defaultShareTitle,
    defaultShareImageUrl,
    sharePath: normalizeSharePath(source.sharePath, defaults.sharePath),
    shareImagePool: safeShareImagePool,
    officialPublishTitle:
      (typeof source.officialPublishTitle === "string" &&
        source.officialPublishTitle.trim()) ||
      defaults.officialPublishTitle,
    officialPublishContent,
    officialPublishContentPool,
    officialPublishPath: normalizeOfficialPublishPath(
      source.officialPublishPath,
      defaults.officialPublishPath
    ),
  };
}

function buildSharePayload(mode, fromButton, runtimeConfig) {
  const config = normalizeShareRuntimeConfig(
    runtimeConfig,
    buildDefaultShareRuntimeConfig()
  );
  const fallbackTitle = fromButton
    ? "老照片一键高清修复，去除划痕、污渍、噪点、模糊；黑白照智能上色"
    : config.defaultShareTitle || DEFAULT_SHARE_TITLE;
  const randomCard = pickRandomShareCard(config.shareImagePool);
  const title =
    randomCard && typeof randomCard.title === "string" && randomCard.title.trim()
      ? randomCard.title.trim()
      : fallbackTitle;
  const imageUrl =
    randomCard && typeof randomCard.imageUrl === "string" && randomCard.imageUrl.trim()
      ? randomCard.imageUrl.trim()
      : config.defaultShareImageUrl || DEFAULT_SHARE_IMAGE_URL;
  const sharePath = String(config.sharePath || DEFAULT_SHARE_PATH);
  const pathSeparator = sharePath.includes("?") ? "&" : "?";

  return {
    title,
    imageUrl,
    path: `${sharePath}${pathSeparator}mode=${encodeURIComponent(mode || DEFAULT_MODE)}`,
  };
}

function pickOfficialPublishContent(runtimeConfig) {
  const config = normalizeShareRuntimeConfig(
    runtimeConfig,
    buildDefaultShareRuntimeConfig()
  );
  const pool =
    Array.isArray(config.officialPublishContentPool) &&
    config.officialPublishContentPool.length > 0
      ? config.officialPublishContentPool
      : [config.officialPublishContent];
  const index = Math.floor(Math.random() * pool.length);
  const selected = String(pool[index] || "").trim();
  return selected || config.officialPublishContent;
}

function pickOfficialPublishCard(runtimeConfig) {
  const config = normalizeShareRuntimeConfig(
    runtimeConfig,
    buildDefaultShareRuntimeConfig()
  );
  const randomCard = pickRandomShareCard(config.shareImagePool);
  const title =
    randomCard && typeof randomCard.title === "string" && randomCard.title.trim()
      ? randomCard.title.trim()
      : config.defaultShareTitle || DEFAULT_SHARE_TITLE;
  const imageUrl =
    randomCard && typeof randomCard.imageUrl === "string" && randomCard.imageUrl.trim()
      ? randomCard.imageUrl.trim()
      : config.defaultShareImageUrl;

  return {
    title,
    imageUrl: normalizeImagePath(imageUrl, config.defaultShareImageUrl),
  };
}

function buildOfficialPublishPayload(runtimeConfig) {
  const config = normalizeShareRuntimeConfig(
    runtimeConfig,
    buildDefaultShareRuntimeConfig()
  );
  const publishCard = pickOfficialPublishCard(config);
  const pool =
    Array.isArray(config.officialPublishContentPool) &&
    config.officialPublishContentPool.length > 0
      ? config.officialPublishContentPool
      : [config.officialPublishContent];
  const contentIndex = Math.floor(Math.random() * pool.length);
  const content = String(pool[contentIndex] || "").trim() || config.officialPublishContent;

  return {
    title: publishCard.title || config.defaultShareTitle || DEFAULT_SHARE_TITLE,
    imageUrl: publishCard.imageUrl,
    content,
    path: config.officialPublishPath || DEFAULT_OFFICIAL_PUBLISH_PATH,
    contentPoolSize: pool.length,
    contentIndex,
  };
}

function pickOfficialPublishImageSource(runtimeConfig) {
  return pickOfficialPublishCard(runtimeConfig).imageUrl;
}

function buildTools(activeMode) {
  return TOOL_DEFS.map((item) => ({
    ...item,
    activeClass: item.mode === activeMode ? "tool-card-active" : "",
  }));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logSaveFailureDiagnostics(scene, payload) {
  // eslint-disable-next-line no-console
  console.error(`[${scene}]`, payload);

  if (typeof wx.getSetting === "function") {
    wx.getSetting({
      success: (res) => {
        // eslint-disable-next-line no-console
        logger.warn(`[${scene} authSetting]`, res && res.authSetting);
      },
      fail: (error) => {
        // eslint-disable-next-line no-console
        logger.warn(`[${scene} getSetting fail]`, error);
      },
    });
  }

  if (typeof wx.getPrivacySetting === "function") {
    wx.getPrivacySetting({
      success: (res) => {
        // eslint-disable-next-line no-console
        logger.warn(`[${scene} privacySetting]`, res);
      },
      fail: (error) => {
        // eslint-disable-next-line no-console
        logger.warn(`[${scene} getPrivacySetting fail]`, error);
      },
    });
  }
}

function isMissingLocalSourceError(message) {
  const text = String(message || "");
  return (
    text.includes("ENOENT") &&
    (text.includes("/uploads/local/") || text.includes("\\uploads\\local\\"))
  );
}

function isModerationRejectedError(message) {
  const text = String(message || "");
  return (
    text.includes("图片审核未通过") ||
    text.includes("图片审核服务暂时不可用") ||
    text.includes("仅支持 JPG/PNG/WEBP 图片")
  );
}

function isPrivacyScopeUndeclaredError(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("not declared in the privacy agreement") ||
    text.includes("errno:112") ||
    text.includes("errno: 112")
  );
}

function isPrivacyRejectedError(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("cancel") ||
    text.includes("deny") ||
    text.includes("disagree") ||
    text.includes("reject") ||
    text.includes("refuse") ||
    text.includes("auth deny") ||
    text.includes("auth denied") ||
    text.includes("用户拒绝")
  );
}

function getCurrentMiniProgramAppId() {
  try {
    if (typeof wx.getAccountInfoSync === "function") {
      const info = wx.getAccountInfoSync();
      const appId = info && info.miniProgram && info.miniProgram.appId;
      if (appId) {
        return String(appId);
      }
    }
  } catch (_error) {
    return "";
  }

  return "";
}

function getModerationErrorPrompt(message) {
  const text = String(message || "");
  if (text.includes("仅支持 JPG/PNG/WEBP 图片")) {
    return {
      title: "图片格式不支持",
      content: "仅支持 JPG/PNG/WEBP 图片，请重新选择照片。",
    };
  }

  if (text.includes("图片审核服务暂时不可用")) {
    return {
      title: "审核失败",
      content: "图片审核服务暂时不可用，请稍后重试。",
    };
  }

  return {
    title: "图片审核未通过",
    content: "当前图片未通过安全审核，请更换图片后重试。",
  };
}

function buildResetImageState() {
  return {
    localPath: "",
    imageKey: "",
    imageUrl: "",
    uploadButtonText: "上传照片",
  };
}

function buildResetShareUnlockState() {
  return {
    showShareUnlockGuide: false,
    shareUnlockCanRefresh: false,
    shareUnlockGranted: false,
    shareUnlockHint: "",
  };
}

function isOfficialPublishCanceled(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("cancel") ||
    text.includes("no publish") ||
    text.includes("no_publish") ||
    text.includes("nopublish") ||
    text.includes("user canceled") ||
    text.includes("user cancelled")
  );
}

function buildOfficialAccountPublishText(customContent = "") {
  const content = String(customContent || "").trim();
  return content || DEFAULT_OFFICIAL_PUBLISH_CONTENT;
}

function normalizeInviteCode(rawValue) {
  const raw = String(rawValue || "").trim();
  if (!raw) {
    return "";
  }

  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch (_error) {
    decoded = raw;
  }

  return decoded.trim().toUpperCase();
}

Page({
  data: {
    titleTopPx: 44,
    navBarHeightPx: 32,
    pageTopPaddingPx: 96,
    uploadBottomPx: 72,
    bottomNoteBottomPx: 8,
    activeMode: DEFAULT_MODE,
    tools: buildTools(DEFAULT_MODE),
    splitPercent: 50,
    splitRightPercent: 50,
    afterImageWidthPercent: 200,
    afterImageLeftPercent: -100,
    localPath: "",
    imageKey: "",
    imageUrl: "",
    busy: false,
    showRepairModal: false,
    modalStatus: "processing",
    modalTitle: "正在修复照片",
    modalHint: "",
    modalProgress: 0,
    modalError: "",
    modalTaskId: "",
    resultBeforeUrl: "",
    resultBeforeDisplayUrl: "",
    resultAfterUrl: "",
    resultAfterDisplayUrl: "",
    resultAfterLoaded: false,
    resultAfterLocalPath: "",
    modalSplitPercent: 50,
    modalSplitRightPercent: 50,
    modalAfterImageWidthPercent: 200,
    modalAfterImageLeftPercent: -100,
    savingResult: false,
    payingUnlock: false,
    hdUnlockAmountText: "9.9",
    uploadButtonText: "上传照片",
    resultWatermarkRows: [6, 20, 34, 48, 62, 76, 90],
    resultWatermarkCols: [0, 1, 2, 3, 4],
    ...buildResetShareUnlockState(),
  },

  onLoad(options) {
    this.shareUnlockAwaitingReturn = false;
    this.shareRuntimeConfig = buildDefaultShareRuntimeConfig();
    this.applyNavLayout();
    void this.loadRemoteShareConfig();
    void this.loadHdUnlockPricing();
    void this.tryBindInviteCodeFromOptions(options);
  },

  onShow() {
    this.applyNavLayout();
    if (this.shareUnlockAwaitingReturn && this.data.showShareUnlockGuide) {
      this.shareUnlockAwaitingReturn = false;
      this.setData({
        shareUnlockCanRefresh: true,
        shareUnlockHint: "已返回本页，点击“刷新状态并免费下载”即可保存。",
      });
    }
  },

  onUnload() {
    this.cancelModalPolling();
    this.stopModalProgressTicker();
  },

  applyNavLayout() {
    const metrics = getNavMetrics();
    const footerMetrics = getFooterMetrics();
    const uploadBottomPx = footerMetrics.wrapPaddingBottomPx + 28;
    const bottomNoteBottomPx = Math.max(4, footerMetrics.wrapPaddingBottomPx);
    const pageTopPaddingPx = Math.max(
      metrics.navBarHeightPx + 20,
      metrics.pageTopPaddingPx - 26
    );

    this.setData({
      titleTopPx: metrics.titleTopPx,
      navBarHeightPx: metrics.titleHeightPx,
      pageTopPaddingPx,
      uploadBottomPx,
      bottomNoteBottomPx,
    });
  },

  getShareRuntimeConfig() {
    if (!this.shareRuntimeConfig) {
      this.shareRuntimeConfig = buildDefaultShareRuntimeConfig();
    }
    return this.shareRuntimeConfig;
  },

  applyShareRuntimeConfig(rawConfig) {
    const nextConfig = normalizeShareRuntimeConfig(
      rawConfig,
      this.getShareRuntimeConfig()
    );
    this.shareRuntimeConfig = nextConfig;
  },

  async loadRemoteShareConfig() {
    if (this.shareConfigLoadPromise) {
      return this.shareConfigLoadPromise;
    }

    this.shareConfigLoadPromise = Promise.resolve()
      .then(async () => {
        const remoteConfig = await getApi().getShareConfig();
        this.applyShareRuntimeConfig(remoteConfig);
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        logger.warn("[load share config failed]", error);
      })
      .finally(() => {
        this.shareConfigLoadPromise = null;
      });

    try {
      await this.shareConfigLoadPromise;
    } catch (_error) {
      // swallowed above
    }
  },

  async loadHdUnlockPricing() {
    try {
      const products = await getApi().listProducts();
      const target = Array.isArray(products)
        ? products.find((item) => item && item.code === HD_UNLOCK_PRODUCT_CODE)
        : null;
      if (!target) {
        return;
      }

      this.setData({
        hdUnlockAmountText: formatFenToYuanText(target.amountFen),
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      logger.warn("[load hd unlock pricing failed]", error);
    }
  },

  onGoHistoryTap() {
    wx.navigateTo({
      url: "/pages/history/index",
      fail: () => {
        wx.showToast({
          title: "页面打开失败",
          icon: "none",
        });
      },
    });
  },

  async tryBindInviteCodeFromOptions(options) {
    const inviteCode = normalizeInviteCode(options && options.inviteCode);
    if (!inviteCode || !INVITE_CODE_REGEX.test(inviteCode)) {
      return;
    }

    if (this.boundInviteCode === inviteCode) {
      return;
    }
    this.boundInviteCode = inviteCode;

    try {
      await getApp().ensureLogin();
      await getApi().bindInviteCode(inviteCode);
    } catch (error) {
      // eslint-disable-next-line no-console
      logger.warn("[bind inviteCode failed]", {
        inviteCode,
        error,
      });
    }
  },

  selectMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode) {
      return;
    }

    this.setData({
      activeMode: mode,
      tools: buildTools(mode),
    });
  },

  onUploadButtonTap() {
    if (this.data.busy) {
      return;
    }
    if (this.shouldIgnoreDuplicateUploadTrigger()) {
      return;
    }
    this.requestPrivacyAuthorization((consented) => {
      if (!consented) {
        return;
      }
      this.startUploadFlow();
    });
  },

  shouldIgnoreDuplicateUploadTrigger() {
    const now = Date.now();
    if (
      this.lastUploadTriggerAt &&
      now - this.lastUploadTriggerAt < DUPLICATE_UPLOAD_TRIGGER_WINDOW_MS
    ) {
      return true;
    }

    this.lastUploadTriggerAt = now;
    return false;
  },

  async startUploadFlow() {
    if (!this.data.localPath) {
      this.chooseImage();
      return;
    }

    this.createTask();
  },

  requestPrivacyAuthorization(onDone) {
    const done = typeof onDone === "function" ? onDone : () => {};
    const authorizeWithOfficialPopup = () => {
      if (typeof wx.requirePrivacyAuthorize !== "function") {
        done(true);
        return;
      }

      wx.requirePrivacyAuthorize({
        success: () => {
          done(true);
        },
        fail: (error) => {
          const msg = String((error && error.errMsg) || "");
          const lowerMsg = msg.toLowerCase();
          // eslint-disable-next-line no-console
          logger.warn("[requirePrivacyAuthorize fail]", error);
          if (isPrivacyScopeUndeclaredError(lowerMsg)) {
            this.showPrivacyScopeUndeclaredModal(msg);
            done(false);
            return;
          }
          if (isPrivacyRejectedError(lowerMsg)) {
            done(false);
            return;
          }
          // 其他隐私授权失败场景静默处理，用户下次点击可重新触发授权。
          done(false);
        },
      });
    };

    if (typeof wx.getPrivacySetting === "function") {
      wx.getPrivacySetting({
        success: (res) => {
          if (!res || !res.needAuthorization) {
            done(true);
            return;
          }
          authorizeWithOfficialPopup();
        },
        fail: () => {
          authorizeWithOfficialPopup();
        },
      });
      return;
    }

    authorizeWithOfficialPopup();
  },

  showPrivacyScopeUndeclaredModal(rawMessage) {
    const appId = getCurrentMiniProgramAppId();
    const appIdHint = appId ? `当前 AppID：${appId}\n` : "";
    const detail = rawMessage ? `\n错误信息：${rawMessage}` : "";
    wx.showModal({
      title: "隐私配置未生效",
      content:
        `${appIdHint}微信后台“用户隐私保护指引”里未声明图片选择权限（对应 chooseMedia/chooseImage）。` +
        "请在后台勾选“用户选中的照片或视频信息”，重新发布后再测试。" +
        detail,
      showCancel: false,
      confirmText: "我知道了",
    });
  },

  chooseImage(retryAfterPrivacyAuth = false, forceLegacyChooseImage = false) {
    const handleSuccess = async (res) => {
      const firstFile = res && res.tempFiles && res.tempFiles[0];
      const tempPath =
        (firstFile && (firstFile.tempFilePath || firstFile.path)) ||
        (res.tempFilePaths && res.tempFilePaths[0]) ||
        "";
      if (!tempPath) {
        return;
      }

      const fileSize =
        firstFile && Number(firstFile.size) > 0 ? Number(firstFile.size) : 0;

      const preparedPath = await this.prepareImageForUpload(
        tempPath,
        fileSize
      );

      this.setData({
        localPath: preparedPath,
        imageKey: "",
        imageUrl: "",
        uploadButtonText: "上传照片",
      }, () => {
        this.createTask(false);
      });
    };

    const handleFail = (error, apiName) => {
      const msg = String((error && error.errMsg) || "");
      const lowerMsg = msg.toLowerCase();
      if (lowerMsg.includes("cancel")) {
        if (apiName === "chooseMedia" && !forceLegacyChooseImage) {
          // 部分机型上 chooseMedia 会直接 cancel，降级到 chooseImage 再试一次。
          this.chooseImage(retryAfterPrivacyAuth, true);
          return;
        }
        wx.showToast({
          title: "已取消选择",
          icon: "none",
        });
        return;
      }
      // eslint-disable-next-line no-console
      logger.warn(`[${apiName} fail]`, error);

      if (isPrivacyScopeUndeclaredError(lowerMsg)) {
        if (apiName === "chooseMedia" && !forceLegacyChooseImage) {
          // 某些后台仅声明了 chooseImage 对应范围，先降级兜底一次。
          this.chooseImage(retryAfterPrivacyAuth, true);
          return;
        }
        this.showPrivacyScopeUndeclaredModal(msg);
        return;
      }

      if (lowerMsg.includes("auth deny") || lowerMsg.includes("auth denied")) {
        wx.showModal({
          title: "需要图片访问权限",
          content: "请在设置中允许访问相册后再上传图片。",
          confirmText: "去设置",
          success: (res) => {
            if (res.confirm) {
              wx.openSetting();
            }
          },
        });
        return;
      }

      if (
        lowerMsg.includes("privacy") ||
        lowerMsg.includes("authorize") ||
        lowerMsg.includes("scope")
      ) {
        if (retryAfterPrivacyAuth) {
          // 授权后再次失败，静默结束，等待用户再次手动触发上传。
          return;
        }
        this.requestPrivacyAuthorization((consented) => {
          if (consented) {
            this.chooseImage(true, false);
          }
        });
        return;
      }

      wx.showToast({
        title: "选择图片失败，请重试",
        icon: "none",
      });
    };

    if (!forceLegacyChooseImage && typeof wx.chooseMedia === "function") {
      wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sourceType: ["album", "camera"],
        sizeType: ["original", "compressed"],
        success: handleSuccess,
        fail: (error) => {
          handleFail(error, "chooseMedia");
        },
      });
      return;
    }

    wx.chooseImage({
      count: 1,
      sizeType: ["original", "compressed"],
      sourceType: ["album", "camera"],
      success: handleSuccess,
      fail: (error) => {
        handleFail(error, "chooseImage");
      },
    });
  },

  async prepareImageForUpload(filePath, knownSize) {
    const fileSize = await this.resolveFileSize(filePath, knownSize);
    if (fileSize <= LARGE_IMAGE_THRESHOLD_BYTES) {
      return filePath;
    }

    return this.compressImage(filePath);
  },

  resolveFileSize(filePath, knownSize) {
    if (Number.isFinite(knownSize) && knownSize > 0) {
      return Promise.resolve(Number(knownSize));
    }

    return new Promise((resolve) => {
      wx.getFileInfo({
        filePath,
        success: (res) => {
          resolve(Number(res.size || 0));
        },
        fail: () => {
          resolve(0);
        },
      });
    });
  },

  compressImage(filePath, quality = COMPRESS_QUALITY) {
    return new Promise((resolve) => {
      wx.compressImage({
        src: filePath,
        quality,
        success: (res) => {
          resolve(res.tempFilePath || filePath);
        },
        fail: () => {
          resolve(filePath);
        },
      });
    });
  },

  async uploadIfNeeded() {
    if (this.data.imageKey) {
      return this.data.imageKey;
    }

    if (!this.data.localPath) {
      throw new Error("请先上传照片");
    }

    const sts = await getApi().getSts().catch((error) => {
      throw new Error(
        `获取上传凭证失败：${error && error.message ? error.message : "unknown"}`
      );
    });
    let result;
    if (sts.mock) {
      result = await getApi().uploadDirect(this.data.localPath).catch((error) => {
        throw new Error(
          `本地上传失败：${error && error.message ? error.message : "unknown"}`
        );
      });
    } else {
      result = await getApi().uploadToOss(this.data.localPath, sts).catch((error) => {
        throw new Error(
          `OSS上传失败：${error && error.message ? error.message : "unknown"}`
        );
      });
    }

    const key = result.key;
    this.setData({
      imageKey: key,
      imageUrl: result.url || "",
    });
    return key;
  },

  async createTask() {
    if (this.data.busy) {
      return;
    }

    try {
      await getApp().ensureLogin();
    } catch (error) {
      // eslint-disable-next-line no-console
      logger.warn("[ensureLogin before createTask failed]", error);
    }

    this.resultAfterLocalizingUrl = "";
    this.resultAfterLocalPathPromise = null;
    this.cancelModalPolling();
    this.stopModalProgressTicker();
    this.setData({
      busy: true,
      showRepairModal: true,
      modalStatus: "processing",
      modalTitle: "正在修复照片",
      modalHint: "正在准备任务...",
      modalProgress: 8,
      modalError: "",
      modalTaskId: "",
      resultBeforeUrl: "",
      resultBeforeDisplayUrl: "",
      resultAfterUrl: "",
      resultAfterDisplayUrl: "",
      resultAfterLoaded: false,
      resultAfterLocalPath: "",
      modalSplitPercent: 50,
      modalSplitRightPercent: 50,
      modalAfterImageWidthPercent: 200,
      modalAfterImageLeftPercent: -100,
    });
    this.startModalProgressTicker();
    this.setModalProgressStage("preparing");

    try {
      this.setModalProgressStage("uploading");
      const inputKey = await this.uploadIfNeeded();
      this.setModalProgressStage("moderating");
      this.setData({
        modalHint: "图片审核中...",
      });
      const task = await getApi().createTask(inputKey, DEFAULT_MODE).catch((error) => {
        throw new Error(
          `创建任务失败：${error && error.message ? error.message : "unknown"}`
        );
      });
      this.setModalProgressStage("queued");

      if (task.trialCreditsGranted > 0) {
        wx.showToast({
          title: `已赠送${task.trialCreditsGranted}次体验`,
          icon: "none",
        });
      }

      this.setData({
        modalTaskId: task.taskId,
        modalHint: "任务已提交，正在修复中...",
      });

      await this.pollTaskToModal(task.taskId);
    } catch (error) {
      const message = error && error.message ? error.message : "提交失败";
      // eslint-disable-next-line no-console
      console.error("[createTask failed]", error);

      if (isModerationRejectedError(message)) {
        const prompt = getModerationErrorPrompt(message);
        this.stopModalProgressTicker();
        this.setData({
          showRepairModal: false,
          ...buildResetImageState(),
        });
        wx.showModal({
          title: prompt.title,
          content: prompt.content,
          showCancel: false,
          success: () => {
            // 审核失败后必须重新选图，避免继续复用当前图片。
            this.chooseImage();
          },
        });
      } else {
        this.stopModalProgressTicker();
        this.setData({
          modalStatus: "failed",
          modalTitle: "提交失败",
          modalHint: "",
          modalError: message,
        });
      }
    } finally {
      this.setData({
        busy: false,
      });
    }
  },

  async pollTaskToModal(taskId) {
    const token = Date.now();
    this.modalPollToken = token;

    for (let i = 0; i < MAX_POLL_COUNT; i += 1) {
      if (this.modalPollToken !== token) {
        return;
      }

      try {
        const task = await getApi().getTask(taskId);
        if (this.modalPollToken !== token) {
          return;
        }

        if (task.status === "succeeded") {
          this.setModalProgressStage("finalizing", 96);
          this.stopModalProgressTicker();

          const localBeforePath =
            typeof this.data.localPath === "string" &&
            this.data.localPath.startsWith("wxfile://")
              ? this.data.localPath
              : "";
          const beforeUrl = localBeforePath || task.inputUrl || this.data.imageUrl || "";
          const afterUrl =
            typeof task.resultUrl === "string" ? task.resultUrl.trim() : "";
          const hdUnlocked = Boolean(task.hdUnlocked);
          if (!afterUrl) {
            const providerHint =
              typeof task.provider === "string" && task.provider
                ? ` (provider=${task.provider})`
                : "";
            throw new Error(`任务已完成但未返回结果图${providerHint}，请重试`);
          }
          const afterPrefetchPromise = this.getLocalPathFromUrl(afterUrl);
          this.resultAfterLocalizingUrl = afterUrl;
          this.resultAfterLocalPathPromise = afterPrefetchPromise;

          this.setData({
            modalStatus: "result",
            modalTitle: "修复结果",
            modalHint: "",
            modalProgress: 100,
            modalError: "",
            resultBeforeUrl: beforeUrl,
            resultBeforeDisplayUrl: beforeUrl,
            resultAfterUrl: afterUrl,
            resultAfterDisplayUrl: afterUrl,
            resultAfterLoaded: false,
            resultAfterLocalPath: "",
            modalSplitPercent: 50,
            modalSplitRightPercent: 50,
            modalAfterImageWidthPercent: 200,
            modalAfterImageLeftPercent: -100,
            ...buildResetShareUnlockState(),
            shareUnlockGranted: hdUnlocked,
            shareUnlockHint: hdUnlocked ? "该照片已解锁，可在历史记录反复下载。" : "",
          });

          void this.warmupHdUnlockOrder(task.taskId, { silent: true });
          void this.applyDisplayPathWhenReady(afterPrefetchPromise, "after", token);
          return;
        }

        if (task.status === "failed") {
          const failedMessage = task.errorMessage || "修复失败，请重试";
          if (isMissingLocalSourceError(failedMessage)) {
            this.setData({
              imageKey: "",
            });
            throw new Error("源图片已失效，请点击“重新修复”重试");
          }
          throw new Error(failedMessage);
        }

        this.setModalProgressStage(task.status === "queued" ? "queued" : "running");
        this.setData({
          modalHint: task.status === "queued" ? "任务排队中，请稍候..." : "AI 正在修复中...",
        });
      } catch (error) {
        if (this.modalPollToken !== token) {
          return;
        }
        const message = error && error.message ? error.message : "轮询失败";
        if (String(message).includes("Task not found")) {
          this.setModalProgressStage("queued", 46);
          this.setData({
            modalHint: "任务已提交，正在同步状态...",
          });
        } else {
          throw new Error(`查询任务失败：${message}`);
        }
      }

      await sleep(POLL_INTERVAL_MS);
    }

    throw new Error("修复超时，请稍后重试");
  },

  cancelModalPolling() {
    this.modalPollToken = null;
  },

  async applyDisplayPathWhenReady(pathPromise, target, token) {
    try {
      const localPath = await pathPromise;
      if (!localPath || this.modalPollToken !== token) {
        return;
      }

      if (target === "before") {
        this.setData({
          resultBeforeDisplayUrl: localPath,
        });
        return;
      }

      this.setData({
        resultAfterLocalPath: localPath,
        resultAfterDisplayUrl: localPath,
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      logger.warn("[applyDisplayPathWhenReady failed]", error);
    }
  },

  getLocalPathFromUrl(url) {
    if (!url) {
      return Promise.resolve("");
    }

    if (typeof url === "string" && url.startsWith("wxfile://")) {
      return Promise.resolve(url);
    }

    if (!this.localDownloadPromiseCache) {
      this.localDownloadPromiseCache = {};
    }

    if (this.localDownloadPromiseCache[url]) {
      // eslint-disable-next-line no-console
      logger.info("[perf index_download_file]", {
        cacheHit: true,
        url,
      });
      return this.localDownloadPromiseCache[url];
    }

    const startedAt = Date.now();
    const promise = new Promise((resolve) => {
      wx.downloadFile({
        url,
        success: (downloadRes) => {
          if (downloadRes.statusCode === 200 && downloadRes.tempFilePath) {
            resolve(downloadRes.tempFilePath);
            return;
          }
          // eslint-disable-next-line no-console
          console.error("[after-image downloadFile non-200]", {
            url,
            statusCode: downloadRes.statusCode,
            errMsg: downloadRes.errMsg || "",
          });
          resolve("");
        },
        fail: (error) => {
          // eslint-disable-next-line no-console
          console.error("[after-image downloadFile fail]", {
            url,
            errMsg: getWxErrorMessage(error),
            error,
          });
          resolve("");
        },
      });
    }).then((localPath) => {
      const costMs = Date.now() - startedAt;
      // eslint-disable-next-line no-console
      logger.info("[perf index_download_file]", {
        url,
        totalMs: costMs,
        success: Boolean(localPath),
        cacheHit: false,
      });

      if (!localPath) {
        delete this.localDownloadPromiseCache[url];
      } else {
        this.localDownloadPromiseCache[url] = Promise.resolve(localPath);
      }
      return localPath;
    });

    this.localDownloadPromiseCache[url] = promise;
    return promise;
  },

  resolveOfficialPublishImagePath(candidatePath) {
    const source = String(candidatePath || "").trim();
    if (!source) {
      return Promise.resolve("");
    }
    if (source.startsWith("wxfile://")) {
      return Promise.resolve(source);
    }
    if (/^https?:\/\//i.test(source)) {
      return this.getLocalPathFromUrl(source);
    }
    if (!source.startsWith("/")) {
      return Promise.resolve("");
    }

    return new Promise((resolve) => {
      if (typeof wx.getImageInfo !== "function") {
        resolve("");
        return;
      }

      wx.getImageInfo({
        src: source,
        success: (res) => {
          resolve((res && res.path) || "");
        },
        fail: () => {
          resolve("");
        },
      });
    });
  },

  onCloseRepairModal() {
    this.clearHdUnlockOrderCache(this.data.modalTaskId);
    this.shareUnlockAwaitingReturn = false;
    this.resultAfterLocalizingUrl = "";
    this.resultAfterLocalPathPromise = null;
    this.cancelModalPolling();
    this.stopModalProgressTicker();
    this.setData({
      busy: false,
      showRepairModal: false,
      modalStatus: "processing",
      modalTitle: "正在修复照片",
      modalHint: "",
      modalProgress: 0,
      modalError: "",
      modalTaskId: "",
      resultBeforeDisplayUrl: "",
      resultAfterDisplayUrl: "",
      resultAfterLoaded: false,
      resultAfterLocalPath: "",
      savingResult: false,
      payingUnlock: false,
      ...buildResetShareUnlockState(),
      ...buildResetImageState(),
    });
  },

  onResultAfterImageLoad() {
    this.setData({
      resultAfterLoaded: true,
    });
  },

  onResultAfterImageError() {
    const fallbackPath =
      this.data.resultAfterLocalPath ||
      this.data.resultBeforeDisplayUrl ||
      this.data.localPath ||
      "";
    this.setData({
      resultAfterLoaded: true,
      ...(fallbackPath ? { resultAfterDisplayUrl: fallbackPath } : {}),
    });
  },

  retryFromModal() {
    this.createTask();
  },

  reprocessFromModal() {
    this.createTask();
  },

  onFreeSaveTap() {
    if (!this.data.resultAfterUrl || this.data.savingResult || this.data.payingUnlock) {
      return;
    }

    if (this.data.shareUnlockGranted) {
      void this.saveModalResult();
      return;
    }

    this.setData({
      showShareUnlockGuide: true,
      shareUnlockCanRefresh: false,
      shareUnlockHint: "",
    });
    void this.warmupHdUnlockOrder(this.data.modalTaskId, { silent: true });
  },

  onCloseShareUnlockGuide() {
    this.shareUnlockAwaitingReturn = false;
    this.setData({
      showShareUnlockGuide: false,
      shareUnlockCanRefresh: false,
      shareUnlockHint: "",
    });
  },

  setUnlockFlowHint(text) {
    this.setData({
      shareUnlockHint: String(text || ""),
    });
  },

  getCachedHdUnlockOrder(taskId) {
    const normalizedTaskId = String(taskId || "").trim();
    const cache = this.hdUnlockOrderCache;
    if (!normalizedTaskId || !cache || cache.taskId !== normalizedTaskId) {
      return null;
    }

    if (Date.now() - Number(cache.createdAt || 0) > HD_UNLOCK_ORDER_CACHE_TTL_MS) {
      this.hdUnlockOrderCache = null;
      return null;
    }

    return cache.order || null;
  },

  async warmupHdUnlockOrder(taskId, options = {}) {
    const normalizedTaskId = String(taskId || "").trim();
    if (!normalizedTaskId) {
      return null;
    }

    const cachedOrder = this.getCachedHdUnlockOrder(normalizedTaskId);
    if (cachedOrder) {
      return cachedOrder;
    }

    if (
      this.hdUnlockOrderWarmupPromise &&
      this.hdUnlockOrderWarmupTaskId === normalizedTaskId
    ) {
      return this.hdUnlockOrderWarmupPromise;
    }

    const silent = Boolean(options && options.silent);
    const promise = Promise.resolve()
      .then(() => getApp().ensureLogin())
      .then(() =>
        createOrderCompat(
          (productCode, nextTaskId) => getApi().createOrder(productCode, nextTaskId),
          HD_UNLOCK_PRODUCT_CODE,
          normalizedTaskId
        )
      )
      .then((order) => {
        this.hdUnlockOrderCache = {
          taskId: normalizedTaskId,
          order,
          createdAt: Date.now(),
        };
        return order;
      })
      .catch((error) => {
        if (silent) {
          // eslint-disable-next-line no-console
          logger.warn("[index warmup hd unlock order failed]", error);
          return null;
        }
        throw error;
      })
      .finally(() => {
        if (this.hdUnlockOrderWarmupPromise === promise) {
          this.hdUnlockOrderWarmupPromise = null;
          this.hdUnlockOrderWarmupTaskId = "";
        }
      });

    this.hdUnlockOrderWarmupPromise = promise;
    this.hdUnlockOrderWarmupTaskId = normalizedTaskId;
    return promise;
  },

  clearHdUnlockOrderCache(taskId) {
    const normalizedTaskId = String(taskId || "").trim();
    if (!normalizedTaskId) {
      this.hdUnlockOrderCache = null;
      return;
    }
    if (
      this.hdUnlockOrderCache &&
      this.hdUnlockOrderCache.taskId === normalizedTaskId
    ) {
      this.hdUnlockOrderCache = null;
    }
  },

  async markCurrentTaskUnlocked(source, orderId) {
    const taskId = String(this.data.modalTaskId || "").trim();
    if (!taskId) {
      return false;
    }

    try {
      await markTaskUnlockedCompat(
        (nextTaskId, nextSource, nextOrderId) =>
          getApi().markTaskUnlocked(nextTaskId, nextSource, nextOrderId),
        taskId,
        source,
        orderId
      );
      this.setData({
        shareUnlockGranted: true,
      });
      return true;
    } catch (error) {
      // eslint-disable-next-line no-console
      logger.warn("[mark task unlocked failed]", {
        source,
        taskId,
        error,
      });
      wx.showToast({
        title: "记录解锁状态失败，请重试",
        icon: "none",
      });
      return false;
    }
  },

  openOfficialAccountProfileFallback(publishText, forUnlockFlow = false) {
    if (publishText && typeof wx.setClipboardData === "function") {
      wx.setClipboardData({
        data: publishText,
      });
    }

    const officialAccountUsername = String(OFFICIAL_ACCOUNT_USERNAME || "").trim();
    if (typeof wx.openOfficialAccountProfile !== "function") {
      if (forUnlockFlow) {
        this.shareUnlockAwaitingReturn = true;
        this.setData({
          shareUnlockCanRefresh: true,
          shareUnlockHint: "已复制发布文案，请手动进入公众号发布后返回本页刷新状态。",
        });
      }
      wx.showModal({
        title: "当前环境不支持直达公众号",
        content: "已复制发布文案，请手动进入公众号发布。",
        showCancel: false,
      });
      return;
    }

    if (!officialAccountUsername) {
      wx.showModal({
        title: "公众号未配置",
        content:
          "请在 miniapp/config/index.js 配置 OFFICIAL_ACCOUNT_USERNAME（公众号原始ID，通常以 gh_ 开头）。",
        showCancel: false,
      });
      return;
    }

    wx.openOfficialAccountProfile({
      username: officialAccountUsername,
      success: () => {
        if (forUnlockFlow) {
          this.shareUnlockAwaitingReturn = true;
          this.setData({
            shareUnlockCanRefresh: true,
            shareUnlockHint: "已打开公众号主页，请发布后返回本页刷新状态。",
          });
        }
      },
      fail: (error) => {
        wx.showModal({
          title: "打开公众号失败",
          content: trimForModal(getWxErrorMessage(error) || "请稍后重试"),
          showCancel: false,
        });
      },
    });
  },

  async onGoOfficialAccountPublish() {
    await this.loadRemoteShareConfig();
    const runtimeConfig = this.getShareRuntimeConfig();
    const publishPayload = buildOfficialPublishPayload(runtimeConfig);
    const publishText = buildOfficialAccountPublishText(publishPayload.content);
    const publishImagePath = await this.resolveOfficialPublishImagePath(
      publishPayload.imageUrl
    );
    // eslint-disable-next-line no-console
    logger.info("[official publish payload]", {
      title: publishPayload.title,
      content: publishText,
      contentPoolSize: publishPayload.contentPoolSize,
      contentIndex: publishPayload.contentIndex,
      imageUrl: publishPayload.imageUrl,
      path: publishPayload.path,
    });
    if (typeof wx.shareToOfficialAccount === "function") {
      const option = {
        title: publishPayload.title,
        content: publishText,
        path: publishPayload.path,
      };
      if (publishImagePath) {
        option.images = [publishImagePath];
      }

      wx.shareToOfficialAccount({
        ...option,
        success: () => {
          this.shareUnlockAwaitingReturn = true;
          this.setData({
            shareUnlockCanRefresh: true,
            shareUnlockHint: "已打开公众号起草页，请发布后返回本页点击刷新。",
          });
        },
        fail: (error) => {
          const msg = getWxErrorMessage(error);
          const lower = String(msg || "").toLowerCase();
          if (isOfficialPublishCanceled(lower)) {
            this.shareUnlockAwaitingReturn = false;
            this.setData({
              shareUnlockHint: "你已取消发布，仍可再次点击“分享图文”。",
            });
            return;
          }

          if (
            lower.includes("not support") ||
            lower.includes("not supported") ||
            lower.includes("not available") ||
            lower.includes("function not exist")
          ) {
            this.openOfficialAccountProfileFallback(publishText, true);
            return;
          }

          wx.showModal({
            title: "打开公众号发布失败",
            content: trimForModal(msg || "请稍后重试"),
            showCancel: false,
          });
        },
      });
      return;
    }

    this.openOfficialAccountProfileFallback(publishText, true);
  },

  async onRefreshShareUnlockStatus() {
    if (!this.data.shareUnlockCanRefresh) {
      wx.showToast({
        title: "请先完成分享图文",
        icon: "none",
      });
      return;
    }

    const marked = await this.markCurrentTaskUnlocked("share");
    if (!marked) {
      return;
    }

    this.shareUnlockAwaitingReturn = false;
    this.setData({
      showShareUnlockGuide: false,
      shareUnlockCanRefresh: false,
      shareUnlockHint: "",
    });

    await this.saveModalResult();
  },

  async onUnlockHdFromModal() {
    if (!this.data.resultAfterUrl || this.data.payingUnlock || this.data.savingResult) {
      return;
    }

    const taskId = String(this.data.modalTaskId || "").trim();
    const trace = createPerfTrace("index_unlock_payment", { taskId });
    trace.mark("tap");
    this.setUnlockFlowHint("正在准备支付...");
    try {
      await getApp().ensureLogin();
      trace.mark("ensure_login_done");
    } catch (error) {
      this.setUnlockFlowHint("");
      wx.showToast({
        title: "微信登录失败，请稍后重试",
        icon: "none",
      });
      return;
    }

    this.setData({ payingUnlock: true });

    try {
      const cachedOrder = this.getCachedHdUnlockOrder(taskId);
      const order = cachedOrder || (await this.warmupHdUnlockOrder(taskId));
      trace.mark("order_ready", {
        orderId: order && order.orderId ? order.orderId : "",
        fromCache: Boolean(cachedOrder),
      });
      if (order && order.mockPayment) {
        await getApi().mockPaid(order.orderId);
        trace.mark("mock_paid_done");
      } else {
        this.setUnlockFlowHint("正在调起微信支付...");
        trace.mark("request_payment_call");
        await requestPayment(order && order.payParams ? order.payParams : {});
        trace.mark("request_payment_resolved");
      }

      this.setUnlockFlowHint("支付成功，正在确认订单...");
      const marked = await this.markCurrentTaskUnlocked("payment", order.orderId);
      if (!marked) {
        return;
      }
      trace.mark("unlock_done");

      this.clearHdUnlockOrderCache(taskId);
      this.setUnlockFlowHint("订单已确认，正在保存图片...");
      trace.mark("save_begin");
      await this.saveModalResult(trace);
    } catch (error) {
      const msg = getWxErrorMessage(error);
      const lowerMsg = String(msg || "").toLowerCase();
      if (lowerMsg.includes("cancel")) {
        this.setUnlockFlowHint("");
        wx.showToast({
          title: "已取消支付",
          icon: "none",
        });
        return;
      }

      this.setUnlockFlowHint("");
      wx.showToast({
        title: trimForModal(msg || "支付失败，请稍后重试", 20),
        icon: "none",
      });
    } finally {
      this.setData({ payingUnlock: false });
    }
  },

  async saveModalResult(trace) {
    if (!this.data.resultAfterUrl || this.data.savingResult) {
      return;
    }

    this.setData({ savingResult: true });
    wx.showLoading({ title: "保存中..." });

    const saveToAlbum = (filePath) => {
      wx.saveImageToPhotosAlbum({
        filePath,
        success: () => {
          wx.hideLoading();
          this.onCloseRepairModal();
          this.setData(buildResetImageState());
          wx.showToast({
            title: "已保存到相册",
            icon: "success",
          });
        },
        fail: (error) => {
          wx.hideLoading();
          this.setData({ savingResult: false });
          const msg = getWxErrorMessage(error);
          logSaveFailureDiagnostics("saveModalResult saveImageToPhotosAlbum fail", {
            errMsg: msg,
            filePath,
            remoteUrl: this.data.resultAfterUrl,
            localPath: this.data.resultAfterLocalPath,
            error,
          });
          if (msg.includes("auth deny") || msg.includes("auth denied")) {
            wx.showModal({
              title: "需要相册权限",
              content: "请在设置中开启保存到相册权限。",
              confirmText: "去设置",
              success: (res) => {
                if (res.confirm) {
                  wx.openSetting();
                }
              },
            });
            return;
          }

          wx.showModal({
            title: "保存失败",
            content: `errMsg: ${trimForModal(msg || "unknown_error")}`,
            showCancel: false,
            confirmText: "知道了",
          });
        },
      });
    };

    const localPreferred = this.data.resultAfterLocalPath;
    if (typeof localPreferred === "string" && localPreferred.startsWith("wxfile://")) {
      saveToAlbum(localPreferred);
      return;
    }

    const remoteSrc = this.data.resultAfterUrl;
    const localizingPromise =
      this.resultAfterLocalizingUrl === remoteSrc && this.resultAfterLocalPathPromise
        ? this.resultAfterLocalPathPromise
        : this.getLocalPathFromUrl(remoteSrc);

    this.resultAfterLocalizingUrl = remoteSrc;
    this.resultAfterLocalPathPromise = localizingPromise;

    const localFromCache = await localizingPromise;
    if (trace) {
      trace.mark("local_file_ready", {
        hasLocalPath: Boolean(localFromCache),
      });
    }
    if (typeof localFromCache === "string" && localFromCache.startsWith("wxfile://")) {
      this.setData({
        resultAfterLocalPath: localFromCache,
      });
      saveToAlbum(localFromCache);
      return;
    }

    wx.hideLoading();
    this.setData({ savingResult: false });
    logSaveFailureDiagnostics("saveModalResult localize failed", {
      url: remoteSrc,
      errMsg: "downloadFile returned empty temp file path",
    });
    wx.showModal({
      title: "下载失败",
      content: "downloadFile 未拿到可保存的临时文件，请截图反馈给开发者。",
      showCancel: false,
      confirmText: "知道了",
    });
  },

  noop() {},

  startModalProgressTicker() {
    this.stopModalProgressTicker();
    this.modalProgressTimer = setInterval(() => {
      if (this.data.modalStatus !== "processing") {
        return;
      }
      this.advanceModalProgressByStage();
    }, 900);
  },

  stopModalProgressTicker() {
    if (this.modalProgressTimer) {
      clearInterval(this.modalProgressTimer);
      this.modalProgressTimer = null;
    }
    this.modalProgressStage = "";
    this.modalProgressStageStartedAt = 0;
  },

  setModalProgressStage(stage, minimum) {
    const config = MODAL_PROGRESS_STAGE_CONFIG[stage];
    if (!config) {
      return;
    }

    const now = Date.now();
    if (this.modalProgressStage !== stage) {
      this.modalProgressStage = stage;
      this.modalProgressStageStartedAt = now;
    } else if (!this.modalProgressStageStartedAt) {
      this.modalProgressStageStartedAt = now;
    }

    const floor = Math.max(
      config.floor,
      Number.isFinite(Number(minimum)) ? Number(minimum) : 0
    );
    this.setModalProgressAtLeast(floor);
  },

  advanceModalProgressByStage() {
    const stage = this.modalProgressStage;
    const config = MODAL_PROGRESS_STAGE_CONFIG[stage];
    if (!config) {
      return;
    }

    const current = Number(this.data.modalProgress || 0);
    if (current >= config.ceiling) {
      return;
    }

    const startedAt = Number(this.modalProgressStageStartedAt || Date.now());
    const elapsedMs = Math.max(0, Date.now() - startedAt);
    const ratio = config.expectedMs > 0 ? Math.min(1, elapsedMs / config.expectedMs) : 1;
    const stagedTarget = config.floor + (config.ceiling - config.floor) * ratio;
    let next = Math.max(current, Math.floor(stagedTarget));
    if (next <= current) {
      next = Math.min(config.ceiling, current + 1);
    }

    if (next > current) {
      this.setData({ modalProgress: next });
    }
  },

  setModalProgressAtLeast(target) {
    const normalized = Math.max(0, Math.min(100, Number(target || 0)));
    if (normalized > Number(this.data.modalProgress || 0)) {
      this.setData({ modalProgress: normalized });
    }
  },

  onSplitTouch(e) {
    const touch = e.touches && e.touches[0];
    if (!touch) {
      return;
    }
    this.updateSplitPercent(touch.clientX);
  },

  updateSplitPercent(clientX) {
    const query = wx.createSelectorQuery();
    query.select(".case-compare").boundingClientRect();
    query.exec((rects) => {
      const rect = rects && rects[0];
      if (!rect || !rect.width) {
        return;
      }

      let percent = ((clientX - rect.left) / rect.width) * 100;
      percent = Math.max(0, Math.min(100, percent));
      const rightPercent = Number((100 - percent).toFixed(1));

      let afterImageWidthPercent = 100;
      let afterImageLeftPercent = 0;

      if (rightPercent > 0 && rightPercent < 100) {
        afterImageWidthPercent = Number((10000 / rightPercent).toFixed(2));
        afterImageLeftPercent = Number(
          (-(percent * 100) / rightPercent).toFixed(2)
        );
      }

      this.setData({
        splitPercent: Number(percent.toFixed(1)),
        splitRightPercent: rightPercent,
        afterImageWidthPercent,
        afterImageLeftPercent,
      });
    });
  },

  onModalSplitTouch(e) {
    const touch = e.touches && e.touches[0];
    if (!touch) {
      return;
    }
    this.updateModalSplitPercent(touch.clientX);
  },

  updateModalSplitPercent(clientX) {
    const query = wx.createSelectorQuery();
    query.select(".repair-result-compare").boundingClientRect();
    query.exec((rects) => {
      const rect = rects && rects[0];
      if (!rect || !rect.width) {
        return;
      }

      let percent = ((clientX - rect.left) / rect.width) * 100;
      percent = Math.max(0, Math.min(100, percent));
      const rightPercent = Number((100 - percent).toFixed(1));

      let afterImageWidthPercent = 100;
      let afterImageLeftPercent = 0;

      if (rightPercent > 0 && rightPercent < 100) {
        afterImageWidthPercent = Number((10000 / rightPercent).toFixed(2));
        afterImageLeftPercent = Number(
          (-(percent * 100) / rightPercent).toFixed(2)
        );
      }

      this.setData({
        modalSplitPercent: Number(percent.toFixed(1)),
        modalSplitRightPercent: rightPercent,
        modalAfterImageWidthPercent: afterImageWidthPercent,
        modalAfterImageLeftPercent: afterImageLeftPercent,
      });
    });
  },

  onShareAppMessage(options) {
    const fromButton = Boolean(options && options.from === "button");
    return buildShareAppMessage(
      buildSharePayload(DEFAULT_MODE, fromButton, this.getShareRuntimeConfig())
    );
  },

  onShareTimeline() {
    const payload = buildSharePayload(
      DEFAULT_MODE,
      false,
      this.getShareRuntimeConfig()
    );
    return buildShareTimeline({
      title: payload.title,
      imageUrl: payload.imageUrl,
      query: `mode=${encodeURIComponent(DEFAULT_MODE)}`,
    });
  },
});
