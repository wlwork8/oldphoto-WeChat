const api = require("../../utils/api");
const { OFFICIAL_ACCOUNT_USERNAME } = require("../../config/index");
const { getNavMetrics } = require("../../utils/nav");
const { normalizeMediaUrl } = require("../../utils/media-url");
const {
  DEFAULT_SHARE_IMAGE_URL,
  SHARE_IMAGE_POOL,
  buildShareCardPool,
  pickRandomShareCard,
} = require("../../config/share-image-pool");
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

const HD_UNLOCK_PRODUCT_CODE = "pack_hd_9_9";
const HD_UNLOCK_ORDER_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SHARE_PATH = "/pages/index/index";
const DEFAULT_OFFICIAL_PUBLISH_TITLE = "一键修复老照片，重拾珍贵记忆。";
const DEFAULT_OFFICIAL_PUBLISH_CONTENT = [
  "一键修复老照片，重拾珍贵记忆。",
  "点击下方蓝色入口即可一键修复老照片",
  "👇👇👇👇👇👇👇👇",
].join("\n");
const DEFAULT_OFFICIAL_PUBLISH_PATH = "pages/index/index";
const STATUS_META = {
  queued: { text: "排队中", className: "status-queued" },
  running: { text: "处理中", className: "status-running" },
  succeeded: { text: "已完成", className: "status-succeeded" },
  failed: { text: "失败", className: "status-failed" },
};

function formatDateTime(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mm}`;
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

function normalizeImagePath(path, fallback = "") {
  const value = String(path || "").trim();
  if (value.startsWith("/") || /^https?:\/\//i.test(value)) {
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
    Array.isArray(shareImagePool) && shareImagePool.length > 0
      ? shareImagePool
      : defaults.shareImagePool;
  const officialPublishContent =
    (typeof source.officialPublishContent === "string" &&
      source.officialPublishContent.trim()) ||
    defaults.officialPublishContent;

  return {
    defaultShareImageUrl,
    sharePath: defaults.sharePath,
    shareImagePool: safeShareImagePool,
    officialPublishTitle:
      (typeof source.officialPublishTitle === "string" &&
        source.officialPublishTitle.trim()) ||
      defaults.officialPublishTitle,
    officialPublishContent,
    officialPublishContentPool: normalizeTextPool(
      source.officialPublishContentPool,
      officialPublishContent
    ),
    officialPublishPath: normalizeOfficialPublishPath(
      source.officialPublishPath,
      defaults.officialPublishPath
    ),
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
      : DEFAULT_OFFICIAL_PUBLISH_TITLE;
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
    title: publishCard.title || DEFAULT_OFFICIAL_PUBLISH_TITLE,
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

Page({
  data: {
    titleTopPx: 44,
    navBarHeightPx: 32,
    pageTopPaddingPx: 96,
    loading: false,
    tasks: [],
    payingUnlock: false,
    savingResult: false,
    savingTaskId: "",
    showUnlockGuide: false,
    unlockTaskId: "",
    unlockResultUrl: "",
    shareUnlockCanRefresh: false,
    shareUnlockHint: "",
    hdUnlockAmountText: "9.9",
  },

  onLoad() {
    this.shareUnlockAwaitingReturn = false;
    this.shareRuntimeConfig = buildDefaultShareRuntimeConfig();
    this.applyNavLayout();
    void this.loadRemoteShareConfig();
    void this.loadHdUnlockPricing();
    this.loadTasks(false);
  },

  onShow() {
    this.applyNavLayout();
    if (this.shareUnlockAwaitingReturn && this.data.showUnlockGuide) {
      this.shareUnlockAwaitingReturn = false;
      this.setData({
        shareUnlockCanRefresh: true,
        shareUnlockHint: "已返回本页，点击“刷新状态并免费下载”即可保存。",
      });
    }
    this.loadTasks(false);
  },

  onPullDownRefresh() {
    this.loadTasks(true);
  },

  applyNavLayout() {
    const metrics = getNavMetrics();
    this.setData({
      titleTopPx: metrics.titleTopPx,
      navBarHeightPx: metrics.titleHeightPx,
      pageTopPaddingPx: metrics.pageTopPaddingPx,
    });
  },

  async loadHdUnlockPricing() {
    try {
      const products = await api.listProducts();
      const target = Array.isArray(products)
        ? products.find((item) => item && item.code === HD_UNLOCK_PRODUCT_CODE)
        : null;
      if (!target) {
        return;
      }

      this.setData({
        hdUnlockAmountText: formatFenToYuanText(target.amountFen),
      });
    } catch (_error) {
      // ignore pricing fallback
    }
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
        const remoteConfig = await api.getShareConfig();
        this.applyShareRuntimeConfig(remoteConfig);
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
      logger.warn("[history load share config failed]", error);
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

  resolveDisplayStatus(taskStatus, hdUnlocked, hdUnlockSource) {
    const statusMeta = STATUS_META[taskStatus] || STATUS_META.queued;
    if (taskStatus !== "succeeded") {
      return {
        displayStatusText: statusMeta.text,
        displayStatusClassName: statusMeta.className,
      };
    }

    if (!hdUnlocked) {
      return {
        displayStatusText: "待支付",
        displayStatusClassName: "status-pending-pay",
      };
    }

    if (hdUnlockSource === "share") {
      return {
        displayStatusText: "已分享",
        displayStatusClassName: "status-shared",
      };
    }

    return {
      displayStatusText: "已支付",
      displayStatusClassName: "status-paid",
    };
  },

  async loadTasks(fromPullDown) {
    if (this.requesting) {
      if (fromPullDown) {
        wx.stopPullDownRefresh();
      }
      return;
    }

    this.requesting = true;
    this.setData({ loading: true });
    const startedAt = Date.now();

    try {
      if (typeof getApp === "function") {
        const app = getApp();
        if (app && typeof app.ensureLogin === "function") {
          await app.ensureLogin();
        }
      }

      const list = await api.listTasks();
      const tasks = (Array.isArray(list) ? list : []).map((item) =>
        this.normalizeTask(item)
      );
      this.setData({ tasks });
      // eslint-disable-next-line no-console
      logger.info("[perf history_load_tasks]", {
        totalMs: Date.now() - startedAt,
        fromPullDown: Boolean(fromPullDown),
        count: tasks.length,
      });
    } catch (_error) {
      wx.showToast({
        title: "加载失败，请重试",
        icon: "none",
      });
    } finally {
      this.requesting = false;
      this.setData({ loading: false });
      if (fromPullDown) {
        wx.stopPullDownRefresh();
      }
    }
  },

  normalizeTask(task) {
    const hdUnlockSource =
      task.hdUnlockSource === "payment" || task.hdUnlockSource === "share"
        ? task.hdUnlockSource
        : "";
    const hdUnlocked = Boolean(task.hdUnlocked);
    const displayStatus = this.resolveDisplayStatus(
      task.status,
      hdUnlocked,
      hdUnlockSource
    );

    return {
      taskId: task.taskId || "",
      inputUrl: normalizeMediaUrl(task.inputUrl) || "",
      resultUrl: normalizeMediaUrl(task.resultUrl) || "",
      errorMessage: task.errorMessage || "",
      hdUnlocked,
      hdUnlockSource,
      createdAtText: formatDateTime(task.createdAt),
      updatedAtText: formatDateTime(task.updatedAt),
      ...displayStatus,
    };
  },

  onBack() {
    wx.navigateBack({
      delta: 1,
      fail: () => {
        wx.reLaunch({
          url: "/pages/index/index",
        });
      },
    });
  },

  async onDeleteTask(e) {
    const { taskId } = e.currentTarget.dataset || {};
    if (!taskId || this.deletingTaskId === taskId) {
      return;
    }

    const modalResult = await new Promise((resolve) => {
      wx.showModal({
        title: "删除记录",
        content: "确认删除这条历史记录吗？",
        confirmText: "删除",
        confirmColor: "#d9534f",
        success: resolve,
        fail: () => resolve({ confirm: false }),
      });
    });

    if (!modalResult.confirm) {
      return;
    }

    this.deletingTaskId = taskId;
    wx.showLoading({ title: "删除中..." });

    try {
      await api.deleteTask(taskId);
      const tasks = (this.data.tasks || []).filter((item) => item.taskId !== taskId);
      this.setData({ tasks });
      wx.hideLoading();
      wx.showToast({
        title: "已删除",
        icon: "success",
      });
    } catch (error) {
      wx.hideLoading();
      wx.showModal({
        title: "删除失败",
        content: getWxErrorMessage(error) || "未知错误",
        showCancel: false,
      });
    } finally {
      this.deletingTaskId = null;
    }
  },

  onSaveResult(e) {
    const { url, taskId, hdUnlocked } = e.currentTarget.dataset || {};
    if (!url) {
      return;
    }

    const unlocked =
      hdUnlocked === true ||
      hdUnlocked === "true" ||
      hdUnlocked === 1 ||
      hdUnlocked === "1";
    if (!unlocked) {
      this.openUnlockGuide(taskId, url);
      return;
    }

    this.saveImageToAlbum(url, taskId);
  },

  openUnlockGuide(taskId, resultUrl) {
    this.shareUnlockAwaitingReturn = false;
    this.setData({
      showUnlockGuide: true,
      unlockTaskId: String(taskId || ""),
      unlockResultUrl: String(resultUrl || ""),
      shareUnlockCanRefresh: false,
      shareUnlockHint: "",
    });
    void this.warmupHdUnlockOrder(taskId, { silent: true });
    void this.warmupResultImage(resultUrl);
  },

  onCloseUnlockGuide() {
    this.shareUnlockAwaitingReturn = false;
    this.setData({
      showUnlockGuide: false,
      unlockTaskId: "",
      unlockResultUrl: "",
      shareUnlockCanRefresh: false,
      shareUnlockHint: "",
    });
  },

  setUnlockFlowHint(text) {
    this.setData({
      shareUnlockHint: String(text || ""),
    });
  },

  getLocalPathFromUrl(url) {
    const remoteUrl = String(url || "").trim();
    if (!remoteUrl) {
      return Promise.resolve("");
    }
    if (remoteUrl.startsWith("wxfile://")) {
      return Promise.resolve(remoteUrl);
    }

    if (!this.localDownloadPromiseCache) {
      this.localDownloadPromiseCache = {};
    }
    if (this.localDownloadPromiseCache[remoteUrl]) {
      // eslint-disable-next-line no-console
      logger.info("[perf history_download_file]", {
        cacheHit: true,
        url: remoteUrl,
      });
      return this.localDownloadPromiseCache[remoteUrl];
    }

    const startedAt = Date.now();
    const promise = new Promise((resolve) => {
      wx.downloadFile({
        url: remoteUrl,
        success: (downloadRes) => {
          if (downloadRes.statusCode === 200 && downloadRes.tempFilePath) {
            resolve(downloadRes.tempFilePath);
            return;
          }
          resolve("");
        },
        fail: () => {
          resolve("");
        },
      });
    }).then((localPath) => {
      // eslint-disable-next-line no-console
      logger.info("[perf history_download_file]", {
        cacheHit: false,
        totalMs: Date.now() - startedAt,
        url: remoteUrl,
        success: Boolean(localPath),
      });
      if (!localPath) {
        delete this.localDownloadPromiseCache[remoteUrl];
      } else {
        this.localDownloadPromiseCache[remoteUrl] = Promise.resolve(localPath);
      }
      return localPath;
    });

    this.localDownloadPromiseCache[remoteUrl] = promise;
    return promise;
  },

  async warmupResultImage(url) {
    const remoteUrl = String(url || "").trim();
    if (!remoteUrl) {
      return "";
    }

    try {
      return await this.getLocalPathFromUrl(remoteUrl);
    } catch (_error) {
      return "";
    }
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
          (productCode, nextTaskId) => api.createOrder(productCode, nextTaskId),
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
          logger.warn("[history warmup hd unlock order failed]", error);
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

  resolveOfficialPublishImagePath(candidatePath) {
    const source = String(candidatePath || "").trim();
    if (!source) {
      return Promise.resolve("");
    }
    if (source.startsWith("wxfile://")) {
      return Promise.resolve(source);
    }
    if (/^https?:\/\//i.test(source)) {
      return new Promise((resolve) => {
        wx.downloadFile({
          url: source,
          success: (res) => {
            if (res.statusCode === 200 && res.tempFilePath) {
              resolve(res.tempFilePath);
              return;
            }
            resolve("");
          },
          fail: () => {
            resolve("");
          },
        });
      });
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

    const taskId = String(this.data.unlockTaskId || "").trim();
    const resultUrl = String(this.data.unlockResultUrl || "").trim();
    if (!taskId || !resultUrl) {
      wx.showToast({
        title: "任务信息缺失，请重试",
        icon: "none",
      });
      return;
    }

    const marked = await this.markTaskUnlocked(taskId, "share");
    if (!marked) {
      return;
    }

    this.onCloseUnlockGuide();
    this.saveImageToAlbum(resultUrl, taskId);
  },

  async onUnlockHdFromModal() {
    if (this.data.payingUnlock || this.data.savingResult) {
      return;
    }

    const taskId = String(this.data.unlockTaskId || "").trim();
    const resultUrl = String(this.data.unlockResultUrl || "").trim();
    const trace = createPerfTrace("history_unlock_payment", { taskId });
    trace.mark("tap");
    if (!taskId || !resultUrl) {
      wx.showToast({
        title: "任务信息缺失，请重试",
        icon: "none",
      });
      return;
    }

    this.setUnlockFlowHint("正在准备支付...");
    try {
      await getApp().ensureLogin();
      trace.mark("ensure_login_done");
    } catch (_error) {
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
        await api.mockPaid(order.orderId);
        trace.mark("mock_paid_done");
      } else {
        this.setUnlockFlowHint("正在调起微信支付...");
        trace.mark("request_payment_call");
        await requestPayment(order && order.payParams ? order.payParams : {});
        trace.mark("request_payment_resolved");
      }

      this.setUnlockFlowHint("支付成功，正在确认订单...");
      const marked = await this.markTaskUnlocked(taskId, "payment", order.orderId);
      if (!marked) {
        return;
      }
      trace.mark("unlock_done");

      this.clearHdUnlockOrderCache(taskId);
      this.setUnlockFlowHint("订单已确认，正在保存图片...");
      this.onCloseUnlockGuide();
      trace.mark("save_begin");
      this.saveImageToAlbum(resultUrl, taskId, trace);
    } catch (error) {
      const msg = getWxErrorMessage(error);
      if (String(msg).toLowerCase().includes("cancel")) {
        this.setUnlockFlowHint("");
        wx.showToast({
          title: "已取消支付",
          icon: "none",
        });
      } else {
        this.setUnlockFlowHint("");
        wx.showToast({
          title: trimForModal(msg || "支付失败，请稍后重试", 20),
          icon: "none",
        });
      }
    } finally {
      this.setData({ payingUnlock: false });
    }
  },

  async markTaskUnlocked(taskId, source, orderId) {
    try {
      await markTaskUnlockedCompat(
        (nextTaskId, nextSource, nextOrderId) =>
          api.markTaskUnlocked(nextTaskId, nextSource, nextOrderId),
        taskId,
        source,
        orderId
      );
      const nextTasks = (this.data.tasks || []).map((item) => {
        if (item.taskId !== taskId) {
          return item;
        }

        const displayStatus = this.resolveDisplayStatus("succeeded", true, source);
        return {
          ...item,
          hdUnlocked: true,
          hdUnlockSource: source,
          ...displayStatus,
        };
      });
      this.setData({ tasks: nextTasks });
      return true;
    } catch (error) {
      wx.showModal({
        title: "解锁失败",
        content: trimForModal(getWxErrorMessage(error) || "请稍后重试"),
        showCancel: false,
      });
      return false;
    }
  },

  saveImageToAlbum(url, taskId, trace) {
    if (!url || this.data.savingResult) {
      return;
    }

    this.setData({
      savingResult: true,
      savingTaskId: String(taskId || ""),
    });
    wx.showLoading({ title: "保存中..." });
    const saveToAlbum = (filePath) => {
      wx.saveImageToPhotosAlbum({
        filePath,
        success: () => {
          wx.hideLoading();
          this.setData({
            savingResult: false,
            savingTaskId: "",
          });
          wx.showToast({
            title: "已保存到相册",
            icon: "success",
          });
        },
        fail: (error) => {
          wx.hideLoading();
          this.setData({
            savingResult: false,
            savingTaskId: "",
          });
          const msg = getWxErrorMessage(error);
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
            content: msg || "未知错误",
            showCancel: false,
          });
        },
      });
    };

    Promise.resolve()
      .then(() => this.getLocalPathFromUrl(url))
      .then((localPath) => {
        if (trace) {
          trace.mark("local_file_ready", {
            hasLocalPath: Boolean(localPath),
          });
        }
        if (typeof localPath === "string" && localPath.startsWith("wxfile://")) {
          saveToAlbum(localPath);
          return;
        }

        wx.hideLoading();
        this.setData({
          savingResult: false,
          savingTaskId: "",
        });
        wx.showModal({
          title: "下载失败",
          content: "未能获取到可保存的临时文件，请稍后重试。",
          showCancel: false,
        });
      })
      .catch((error) => {
        wx.hideLoading();
        this.setData({
          savingResult: false,
          savingTaskId: "",
        });
        wx.showModal({
          title: "下载失败",
          content: getWxErrorMessage(error) || "未知错误",
          showCancel: false,
        });
      });
  },

  noop() {},
});
