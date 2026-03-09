const { BASE_URL } = require("../config/index");
const { request } = require("./request");

const ALLOWED_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function wxLogin(code, legacyUserId) {
  return request({
    url: "/auth/wx-login",
    method: "POST",
    data: {
      code,
      ...(legacyUserId ? { legacyUserId } : {}),
    },
  });
}

function getSts() {
  return request({
    url: "/upload/sts",
    method: "POST",
  });
}

function getShareConfig() {
  return request({
    url: "/share/config",
    method: "GET",
  });
}

function uploadDirect(filePath) {
  assertSupportedImageExtension(filePath);
  const authToken = wx.getStorageSync("authToken");
  const url = `${BASE_URL}/upload/direct`;
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url,
      filePath,
      name: "file",
      header: {
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      success(res) {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          // eslint-disable-next-line no-console
          console.error("[uploadDirect non-2xx]", {
            url,
            statusCode: res.statusCode,
            data: res.data,
          });
          reject(
            new Error(
              `[upload/direct] upload failed (status ${res.statusCode})`
            )
          );
          return;
        }

        try {
          const data =
            typeof res.data === "string" ? JSON.parse(res.data) : res.data;
          resolve(data);
        } catch (error) {
          // eslint-disable-next-line no-console
          console.error("[uploadDirect parse failed]", {
            url,
            raw: res.data,
            error,
          });
          reject(new Error("[upload/direct] invalid response body"));
        }
      },
      fail(err) {
        const msg = err && err.errMsg ? err.errMsg : "upload_network_error";
        // eslint-disable-next-line no-console
        console.error("[uploadDirect fail]", {
          url,
          err,
        });
        reject(new Error(`[upload/direct] ${msg}`));
      },
    });
  });
}

function uploadToOss(filePath, sts) {
  const ext = assertSupportedImageExtension(filePath);
  const objectKey = `${sts.keyPrefix}${Date.now()}-${Math.floor(
    Math.random() * 1000000
  )}${ext}`;
  const url = sts.endpoint;

  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url,
      filePath,
      name: "file",
      formData: {
        ...(sts.formData || {}),
        key: objectKey,
      },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ key: objectKey });
          return;
        }

        // eslint-disable-next-line no-console
        console.error("[uploadToOss non-2xx]", {
          url,
          statusCode: res.statusCode,
          data: res.data,
        });
        reject(new Error(`[oss upload] failed (status ${res.statusCode})`));
      },
      fail(err) {
        const msg = err && err.errMsg ? err.errMsg : "upload_network_error";
        // eslint-disable-next-line no-console
        console.error("[uploadToOss fail]", {
          url,
          err,
        });
        reject(new Error(`[oss upload] ${msg}`));
      },
    });
  });
}

function resolveUploadExtension(filePath) {
  const raw = String(filePath || "").toLowerCase();
  const match = raw.match(/\.([a-z0-9]+)(?:$|\?)/i);
  if (!match || !match[1]) {
    return ".jpg";
  }
  return `.${match[1]}`;
}

function assertSupportedImageExtension(filePath) {
  const ext = resolveUploadExtension(filePath);
  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    throw new Error("仅支持 JPG/PNG/WEBP 图片");
  }
  return ext;
}

function createTask(inputKey, mode) {
  return request({
    url: "/tasks",
    method: "POST",
    timeout: 60000,
    data: {
      inputKey,
      mode,
    },
  });
}

function getTask(taskId) {
  return request({
    url: `/tasks/${taskId}`,
    method: "GET",
  });
}

function markTaskUnlocked(taskId, source, orderId) {
  return request({
    url: `/tasks/${taskId}/unlock`,
    method: "POST",
    data: {
      source,
      ...(orderId ? { orderId } : {}),
    },
  });
}

function deleteTask(taskId) {
  return request({
    url: `/tasks/${taskId}`,
    method: "DELETE",
  });
}

async function listTasks() {
  try {
    return await request({
      url: "/tasks/list",
      method: "GET",
    });
  } catch (error) {
    if (!isNotFoundError(error, "/tasks/list")) {
      throw error;
    }

    return request({
      url: "/tasks",
      method: "GET",
    });
  }
}

function isNotFoundError(error, path) {
  const message =
    error && typeof error.message === "string" ? error.message : "";
  return (
    message.includes(`[GET ${path}]`) && message.includes("(status 404)")
  );
}

function listProducts() {
  return request({
    url: "/pay/products",
    method: "GET",
  });
}

function getPaymentCapabilities() {
  return request({
    url: "/pay/capabilities",
    method: "GET",
  });
}

function createOrder(productCode, taskId) {
  return request({
    url: "/pay/orders",
    method: "POST",
    data: {
      productCode,
      ...(taskId ? { taskId } : {}),
    },
  });
}

function confirmOrder(orderId) {
  return request({
    url: `/pay/orders/${orderId}/confirm`,
    method: "GET",
  });
}

function mockPaid(orderId) {
  return request({
    url: `/pay/orders/${orderId}/mock-paid`,
    method: "POST",
  });
}

function getInviteSummary() {
  return request({
    url: "/invite/summary",
    method: "GET",
  });
}

function bindInviteCode(inviteCode) {
  return request({
    url: "/invite/bind",
    method: "POST",
    data: { inviteCode },
  });
}

module.exports = {
  wxLogin,
  getSts,
  getShareConfig,
  uploadDirect,
  uploadToOss,
  createTask,
  getTask,
  markTaskUnlocked,
  deleteTask,
  listTasks,
  listProducts,
  getPaymentCapabilities,
  createOrder,
  confirmOrder,
  mockPaid,
  getInviteSummary,
  bindInviteCode,
};
