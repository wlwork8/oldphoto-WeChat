const { BASE_URL } = require("../config/index");

function request(
  { url, method = "GET", data = {}, header = {}, timeout = 8000 },
  allowAuthRetry = true
) {
  const authToken = wx.getStorageSync("authToken");
  const fullUrl = `${BASE_URL}${url}`;

  return new Promise((resolve, reject) => {
    wx.request({
      url: fullUrl,
      method,
      timeout,
      data,
      header: {
        "content-type": "application/json",
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...header,
      },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
          return;
        }

        const rawMessage = res.data && res.data.message;
        const message = Array.isArray(rawMessage)
          ? rawMessage.join("; ")
          : typeof rawMessage === "string"
            ? rawMessage
            : `request failed (${res.statusCode})`;
        const err = new Error(
          `[${method} ${url}] ${message} (status ${res.statusCode})`
        );

        if (shouldRetryWithReLogin(res.statusCode, url, allowAuthRetry)) {
          retryWithReLogin({ url, method, data, header, timeout })
            .then(resolve)
            .catch((retryError) => {
              reject(retryError instanceof Error ? retryError : err);
            });
          return;
        }

        // eslint-disable-next-line no-console
        console.error("[request non-2xx]", {
          method,
          url: fullUrl,
          statusCode: res.statusCode,
          responseData: res.data,
        });
        reject(err);
      },
      fail(err) {
        const msg = err && err.errMsg ? err.errMsg : "network_error";
        const wrapped = new Error(`[${method} ${url}] ${msg}`);
        // eslint-disable-next-line no-console
        console.error("[request fail]", {
          method,
          url: fullUrl,
          err,
        });
        reject(wrapped);
      },
    });
  });
}

function shouldRetryWithReLogin(statusCode, url, allowAuthRetry) {
  if (!allowAuthRetry || statusCode !== 401) {
    return false;
  }
  // Avoid recursive retry around login API itself.
  return String(url || "") !== "/auth/wx-login";
}

function retryWithReLogin(requestOptions) {
  invalidateLoginState();
  const app = getAppSafe();
  if (!app || typeof app.ensureLogin !== "function") {
    return Promise.reject(new Error("Re-login unavailable."));
  }

  return Promise.resolve()
    .then(() => app.ensureLogin())
    .then(() => request(requestOptions, false));
}

function invalidateLoginState() {
  wx.removeStorageSync("authToken");
  wx.removeStorageSync("userId");
  const app = getAppSafe();
  if (!app || !app.globalData) {
    return;
  }
  app.globalData.userId = "";
  app.globalData.authToken = "";
  app.globalData.loginChecked = false;
}

function getAppSafe() {
  try {
    return getApp();
  } catch (_error) {
    return null;
  }
}

module.exports = {
  request,
};
