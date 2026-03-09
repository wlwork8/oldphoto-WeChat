function requestPayment(payParams) {
  return new Promise((resolve, reject) => {
    wx.requestPayment({
      timeStamp: String(payParams.timeStamp || ""),
      nonceStr: payParams.nonceStr || "",
      package: payParams.package || "",
      signType: payParams.signType || "RSA",
      paySign: payParams.paySign || "",
      success: resolve,
      fail: reject,
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const PAYMENT_CAPABILITY_CACHE_KEY = "paymentCapabilityCacheV1";
const PAYMENT_CAPABILITY_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const capabilityState = {
  loaded: false,
  updatedAt: 0,
  createOrderTaskId: null,
  unlockOrderId: null,
  confirmOrderEndpoint: null,
};

function canUseStorage() {
  return (
    typeof wx !== "undefined" &&
    wx &&
    typeof wx.getStorageSync === "function" &&
    typeof wx.setStorageSync === "function"
  );
}

function loadCapabilityState() {
  if (capabilityState.loaded) {
    return;
  }
  capabilityState.loaded = true;

  if (!canUseStorage()) {
    return;
  }

  try {
    const cached = wx.getStorageSync(PAYMENT_CAPABILITY_CACHE_KEY);
    if (!cached || typeof cached !== "object") {
      return;
    }
    const updatedAt = Number(cached.updatedAt || 0);
    if (!updatedAt || Date.now() - updatedAt > PAYMENT_CAPABILITY_CACHE_TTL_MS) {
      return;
    }

    for (const key of ["createOrderTaskId", "unlockOrderId", "confirmOrderEndpoint"]) {
      const value = cached[key];
      if (value === true || value === false) {
        capabilityState[key] = value;
      }
    }
    capabilityState.updatedAt = updatedAt;
  } catch (_error) {
    // ignore storage cache read failures
  }
}

function persistCapabilityState() {
  if (!canUseStorage()) {
    return;
  }

  try {
    wx.setStorageSync(PAYMENT_CAPABILITY_CACHE_KEY, {
      updatedAt: capabilityState.updatedAt,
      createOrderTaskId: capabilityState.createOrderTaskId,
      unlockOrderId: capabilityState.unlockOrderId,
      confirmOrderEndpoint: capabilityState.confirmOrderEndpoint,
    });
  } catch (_error) {
    // ignore storage cache write failures
  }
}

function getCapability(name) {
  loadCapabilityState();
  return capabilityState[name];
}

function setCapability(name, supported) {
  loadCapabilityState();
  capabilityState[name] = supported;
  capabilityState.updatedAt = Date.now();
  persistCapabilityState();
}

function applyCapabilities(capabilities) {
  if (!capabilities || typeof capabilities !== "object") {
    return;
  }
  for (const key of ["createOrderTaskId", "unlockOrderId", "confirmOrderEndpoint"]) {
    const value = capabilities[key];
    if (value === true || value === false) {
      setCapability(key, value);
    }
  }
}

function getErrorText(error) {
  if (!error) {
    return "";
  }
  if (typeof error.message === "string" && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error.errMsg === "string" && error.errMsg.trim()) {
    return error.errMsg.trim();
  }
  return String(error);
}

function isUnsupportedFieldError(error, fieldName) {
  const text = getErrorText(error).toLowerCase();
  const normalizedField = String(fieldName || "").trim().toLowerCase();
  if (!normalizedField) {
    return false;
  }

  return (
    text.includes(`property ${normalizedField} should not exist`) ||
    (text.includes(normalizedField) && text.includes("should not exist"))
  );
}

function isLegacyConfirmEndpointMissing(error) {
  const text = getErrorText(error);
  return (
    text.includes("[GET /pay/orders/") &&
    text.includes("/confirm]") &&
    text.includes("(status 404)")
  );
}

function isCapabilityEndpointMissing(error) {
  const text = getErrorText(error);
  return (
    text.includes("[GET /pay/capabilities]") &&
    text.includes("(status 404)")
  );
}

async function confirmOrderPaid(confirmFn, orderId, options = {}) {
  const retries = Math.max(1, Number(options.retries || 4));
  const delayMs = Math.max(0, Number(options.delayMs || 1200));
  let lastResult = null;
  let lastError = null;

  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      lastResult = await Promise.resolve().then(() => confirmFn(orderId));
      const state = String((lastResult && lastResult.state) || "").toUpperCase();
      if (lastResult && lastResult.paid) {
        return lastResult;
      }
      if (
        state &&
        !["PENDING", "NOTPAY", "USERPAYING", "PROCESSING", "ACCEPT"].includes(state)
      ) {
        return lastResult;
      }
    } catch (error) {
      lastError = error;
    }

    if (attempt < retries - 1) {
      await sleep(delayMs);
    }
  }

  if (lastResult) {
    return lastResult;
  }
  throw lastError || new Error("Order confirmation failed.");
}

async function createOrderCompat(createOrderFn, productCode, taskId) {
  const hasTaskId = Boolean(String(taskId || "").trim());
  if (!hasTaskId) {
    return createOrderFn(productCode);
  }

  const createOrderTaskIdSupported = getCapability("createOrderTaskId");
  if (createOrderTaskIdSupported === false) {
    return createOrderFn(productCode);
  }

  try {
    const result = await createOrderFn(productCode, taskId);
    setCapability("createOrderTaskId", true);
    return result;
  } catch (error) {
    if (taskId && isUnsupportedFieldError(error, "taskId")) {
      setCapability("createOrderTaskId", false);
      return createOrderFn(productCode);
    }
    throw error;
  }
}

async function confirmOrderPaidCompat(confirmFn, orderId, options = {}) {
  const confirmOrderSupported = getCapability("confirmOrderEndpoint");
  if (confirmOrderSupported === false) {
    return {
      orderId,
      paid: true,
      state: "LEGACY_CONFIRMED",
    };
  }

  try {
    const result = await confirmOrderPaid(confirmFn, orderId, options);
    setCapability("confirmOrderEndpoint", true);
    return result;
  } catch (error) {
    if (isLegacyConfirmEndpointMissing(error)) {
      setCapability("confirmOrderEndpoint", false);
      return {
        orderId,
        paid: true,
        state: "LEGACY_CONFIRMED",
      };
    }
    throw error;
  }
}

async function markTaskUnlockedCompat(markTaskUnlockedFn, taskId, source, orderId) {
  const hasOrderId = Boolean(String(orderId || "").trim());
  if (!hasOrderId) {
    return markTaskUnlockedFn(taskId, source);
  }

  const unlockOrderIdSupported = getCapability("unlockOrderId");
  if (unlockOrderIdSupported === false) {
    return markTaskUnlockedFn(taskId, source);
  }

  try {
    const result = await markTaskUnlockedFn(taskId, source, orderId);
    setCapability("unlockOrderId", true);
    return result;
  } catch (error) {
    if (orderId && isUnsupportedFieldError(error, "orderId")) {
      setCapability("unlockOrderId", false);
      return markTaskUnlockedFn(taskId, source);
    }
    throw error;
  }
}

async function warmupPaymentCapabilities(fetchFn) {
  loadCapabilityState();
  if (
    capabilityState.createOrderTaskId !== null &&
    capabilityState.unlockOrderId !== null &&
    capabilityState.confirmOrderEndpoint !== null
  ) {
    return {
      createOrderTaskId: capabilityState.createOrderTaskId,
      unlockOrderId: capabilityState.unlockOrderId,
      confirmOrderEndpoint: capabilityState.confirmOrderEndpoint,
    };
  }

  try {
    const capabilities = await fetchFn();
    applyCapabilities(capabilities);
    return capabilities;
  } catch (error) {
    if (isCapabilityEndpointMissing(error)) {
      return null;
    }
    throw error;
  }
}

module.exports = {
  requestPayment,
  confirmOrderPaid,
  createOrderCompat,
  confirmOrderPaidCompat,
  markTaskUnlockedCompat,
  warmupPaymentCapabilities,
};
