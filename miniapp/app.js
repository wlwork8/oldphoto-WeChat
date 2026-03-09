const { isValidInviteCode, normalizeInviteCode } = require("./utils/share");
const { warmupPaymentCapabilities } = require("./utils/payment");
const logger = require("./utils/logger");

let apiModule = null;

function getApi() {
  if (!apiModule) {
    apiModule = require("./utils/api");
  }
  return apiModule;
}

App({
  globalData: {
    userId: "",
    authToken: "",
    loginChecked: false,
    inviteCode: "",
    miniProgramVersion: "",
    miniProgramEnvVersion: "",
  },

  onLaunch() {
    this.refreshMiniProgramVersionInfo();

    const cachedInviteCode = this.normalizeInviteCodeFromInput(
      wx.getStorageSync("inviteCode")
    );
    if (cachedInviteCode) {
      this.globalData.inviteCode = cachedInviteCode;
    }

    // Trigger login in background on first app launch so invite code is ready for sharing.
    this.ensureLogin().catch((error) => {
      logger.warn("[onLaunch ensureLogin failed]", error);
    });

    warmupPaymentCapabilities(() => getApi().getPaymentCapabilities()).catch(
      (error) => {
        logger.warn("[warmup payment capabilities failed]", error);
      }
    );
  },

  ensureLogin() {
    if (this.loginPromise) {
      return this.loginPromise;
    }

    const cachedUserId = wx.getStorageSync("userId");
    const cachedAuthToken = wx.getStorageSync("authToken");
    const cachedInviteCode = this.normalizeInviteCodeFromInput(
      wx.getStorageSync("inviteCode")
    );
    if (cachedInviteCode) {
      this.globalData.inviteCode = cachedInviteCode;
    }
    if (
      this.globalData.loginChecked &&
      this.globalData.userId &&
      this.globalData.authToken
    ) {
      return Promise.resolve(this.globalData.userId);
    }

    if (cachedUserId && cachedAuthToken) {
      this.globalData.userId = String(cachedUserId);
      this.globalData.authToken = String(cachedAuthToken);
      this.globalData.loginChecked = true;
      return Promise.resolve(this.globalData.userId);
    }

    const legacyUserId = cachedUserId ? String(cachedUserId) : undefined;
    if (legacyUserId) {
      wx.removeStorageSync("userId");
    }
    wx.removeStorageSync("authToken");

    const app = this;
    this.loginPromise = wxLogin()
      .then(function onWxLogin(loginRes) {
        return getApi().wxLogin((loginRes && loginRes.code) || "", legacyUserId);
      })
      .then(function onLoginSuccess(data) {
        if (!data || !data.userId || !data.token) {
          throw new Error("wx-login response missing userId or token");
        }
        wx.setStorageSync("userId", data.userId);
        wx.setStorageSync("authToken", data.token);
        app.globalData.userId = data.userId;
        app.globalData.authToken = data.token;
        app.globalData.loginChecked = true;
        const remoteInviteCode = app.normalizeInviteCodeFromInput(data.inviteCode);
        const inviteCode = remoteInviteCode || app.buildFallbackInviteCode(data.userId);
        app.persistInviteCode(inviteCode);
        return data.userId;
      })
      .catch(function onLoginFail(error) {
        wx.removeStorageSync("userId");
        wx.removeStorageSync("authToken");
        app.globalData.userId = "";
        app.globalData.authToken = "";
        app.globalData.loginChecked = false;
        throw error;
      })
      .finally(function clearLoginPromise() {
        app.loginPromise = null;
      });

    return this.loginPromise;
  },

  getInviteCode() {
    const current = this.normalizeInviteCodeFromInput(this.globalData.inviteCode);
    if (current) {
      this.persistInviteCode(current);
      return current;
    }

    const cached = this.normalizeInviteCodeFromInput(wx.getStorageSync("inviteCode"));
    if (cached) {
      this.persistInviteCode(cached);
      return cached;
    }

    const userId = String(this.globalData.userId || wx.getStorageSync("userId") || "");
    const fallback = this.buildFallbackInviteCode(userId);
    this.persistInviteCode(fallback);
    return fallback;
  },

  persistInviteCode(inviteCode) {
    const normalized = this.normalizeInviteCodeFromInput(inviteCode);
    if (!normalized) {
      return;
    }

    this.globalData.inviteCode = normalized;
    wx.setStorageSync("inviteCode", normalized);
  },

  normalizeInviteCodeFromInput(inviteCode) {
    const normalized = normalizeInviteCode(inviteCode);
    if (!isValidInviteCode(normalized)) {
      return "";
    }
    return normalized;
  },

  buildFallbackInviteCode(userId) {
    const normalized = String(userId || "")
      .replace(/[^0-9a-zA-Z]/g, "")
      .toUpperCase();
    if (!normalized) {
      return "";
    }
    const suffix = (normalized.slice(-8) || "00000000").padStart(8, "0");
    return `SIYI${suffix}`;
  },

  refreshMiniProgramVersionInfo() {
    let version = "";
    let envVersion = "";
    try {
      if (typeof wx.getAccountInfoSync === "function") {
        const info = wx.getAccountInfoSync();
        const miniProgram = (info && info.miniProgram) || {};
        version = String(miniProgram.version || "").trim();
        envVersion = String(miniProgram.envVersion || "").trim();
      }
    } catch (_error) {
      // ignore
    }

    this.globalData.miniProgramVersion = version;
    this.globalData.miniProgramEnvVersion = envVersion;
    return {
      version,
      envVersion,
    };
  },

  getMiniProgramDisplayVersion() {
    const info = this.refreshMiniProgramVersionInfo();
    if (info.version) {
      return info.version;
    }

    switch (info.envVersion) {
      case "develop":
        return "\u5f00\u53d1\u7248";
      case "trial":
        return "\u4f53\u9a8c\u7248";
      case "release":
        return "\u6b63\u5f0f\u7248";
      default:
        return "\u672a\u77e5";
    }
  },
});

function wxLogin() {
  return new Promise(function createLoginPromise(resolve, reject) {
    wx.login({
      success: resolve,
      fail: reject,
    });
  });
}
