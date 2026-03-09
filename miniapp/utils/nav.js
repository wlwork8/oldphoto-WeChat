function getDefaultSystemInfo() {
  return {
    statusBarHeight: 20,
    windowWidth: 375,
    windowHeight: 667,
    screenHeight: 667,
    safeArea: {
      bottom: 667,
    },
    system: "",
    platform: "",
  };
}

function toFiniteNumber(value, fallback) {
  const next = Number(value);
  return Number.isFinite(next) ? next : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function safeSyncCall(fn) {
  try {
    return typeof fn === "function" ? fn() : null;
  } catch (_error) {
    return null;
  }
}

function getSystemInfo() {
  const defaults = getDefaultSystemInfo();

  const windowInfo = safeSyncCall(wx.getWindowInfo);
  const deviceInfo = safeSyncCall(wx.getDeviceInfo);
  const appBaseInfo = safeSyncCall(wx.getAppBaseInfo);

  if (windowInfo || deviceInfo || appBaseInfo) {
    const statusBarHeight = clamp(
      toFiniteNumber(
        windowInfo && windowInfo.statusBarHeight,
        defaults.statusBarHeight
      ),
      0,
      80
    );
    const windowWidth = clamp(
      toFiniteNumber(windowInfo && windowInfo.windowWidth, defaults.windowWidth),
      280,
      1024
    );
    const windowHeight = clamp(
      toFiniteNumber(windowInfo && windowInfo.windowHeight, defaults.windowHeight),
      320,
      2400
    );
    const screenHeight = clamp(
      toFiniteNumber(
        (windowInfo && windowInfo.screenHeight) ||
          (deviceInfo && deviceInfo.screenHeight),
        defaults.screenHeight
      ),
      320,
      2600
    );

    return {
      ...defaults,
      ...(windowInfo || {}),
      ...(deviceInfo || {}),
      ...(appBaseInfo || {}),
      statusBarHeight,
      windowWidth,
      windowHeight,
      screenHeight,
      safeArea: (windowInfo && windowInfo.safeArea) || defaults.safeArea,
      system: String(
        (deviceInfo && deviceInfo.system) ||
          (appBaseInfo && appBaseInfo.system) ||
          defaults.system
      ),
      platform: String(
        (deviceInfo && deviceInfo.platform) ||
          (appBaseInfo && appBaseInfo.platform) ||
          defaults.platform
      ),
    };
  }

  // Fallback for old base library.
  const legacyInfo = safeSyncCall(wx.getSystemInfoSync);
  return legacyInfo || defaults;
}

function getNavMetrics() {
  const systemInfo = getSystemInfo();
  const statusBarHeight = clamp(
    toFiniteNumber(systemInfo.statusBarHeight, 20),
    0,
    80
  );
  const windowWidth = clamp(toFiniteNumber(systemInfo.windowWidth, 375), 280, 1024);
  const fontScale = clamp(getFontScale(systemInfo), 0.9, 1.25);
  const navScale = fontScale > 1 ? Math.min(1.18, fontScale) : 1;
  const menuTop = clamp(statusBarHeight + 8, 24, 96);
  const menuHeight = Math.round(clamp(32 * navScale, 30, 44));
  const menuBottom = menuTop + menuHeight;
  const navBarHeight = clamp(menuHeight + 16, 44, 64);
  const contentTopPadding = clamp(menuBottom + 16, 72, 172);
  const heroHeight = clamp(menuBottom + 24, 88, 184);

  return {
    titleTopPx: Math.round(menuTop),
    titleHeightPx: Math.round(menuHeight),
    navBarHeightPx: Math.round(navBarHeight),
    pageTopPaddingPx: Math.round(contentTopPadding),
    heroHeightPx: Math.round(heroHeight),
    windowWidthPx: Math.round(windowWidth),
  };
}

function getSafeBottomInset(systemInfo) {
  const safeArea = systemInfo.safeArea;
  const screenHeight = toFiniteNumber(
    systemInfo.screenHeight || systemInfo.windowHeight,
    0
  );

  if (!safeArea || !screenHeight) {
    return 0;
  }

  const safeBottom = toFiniteNumber(safeArea.bottom, screenHeight);
  return clamp(Math.round(screenHeight - safeBottom), 0, 80);
}

function isIOS(systemInfo) {
  const system = String(systemInfo.system || "").toLowerCase();
  const platform = String(systemInfo.platform || "").toLowerCase();
  return system.includes("ios") || platform === "ios";
}

function getFontScale(systemInfo) {
  const fromScaleFactor = toFiniteNumber(systemInfo.fontSizeScaleFactor, 0);
  if (Number.isFinite(fromScaleFactor) && fromScaleFactor > 0) {
    return clamp(fromScaleFactor, 0.85, 1.8);
  }

  const fromFontSetting = toFiniteNumber(systemInfo.fontSizeSetting, 0);
  if (Number.isFinite(fromFontSetting) && fromFontSetting > 0) {
    const baseSize = isIOS(systemInfo) ? 17 : 16;
    return clamp(fromFontSetting / baseSize, 0.85, 1.8);
  }

  return 1;
}

function getFooterMetrics() {
  const systemInfo = getSystemInfo();
  const safeBottomInsetPx = clamp(getSafeBottomInset(systemInfo), 0, 48);
  const windowWidthPx = clamp(
    toFiniteNumber(systemInfo.windowWidth, 375),
    280,
    1024
  );
  const ios = isIOS(systemInfo);
  const fontScale = getFontScale(systemInfo);
  const textScale = fontScale > 1 ? Math.min(1.5, fontScale) : Math.max(0.95, fontScale);
  const pillScale = fontScale > 1 ? Math.min(1.18, fontScale) : 1;
  const scale = Math.max(0.96, Math.min(1.08, windowWidthPx / 375));
  const textSizePx = Number((12 * scale * textScale + (ios ? 0.3 : 0)).toFixed(2));
  const textLineHeightPx = Number(Math.max(16, textSizePx * 1.28).toFixed(2));
  const pillHeightPx = Math.round(44 * pillScale);
  const itemHeightPx = Math.round(39 * pillScale);

  // Normalize bottom spacing across iOS/Android and model variations.
  const wrapPaddingBottomPx = Math.min(18, safeBottomInsetPx);
  const pillMarginBottomPx = safeBottomInsetPx > 0 ? 6 : 8;

  return {
    safeBottomInsetPx,
    wrapPaddingBottomPx,
    pillMarginBottomPx,
    pillHeightPx,
    itemHeightPx,
    textSizePx,
    textLineHeightPx,
  };
}

module.exports = {
  getNavMetrics,
  getFooterMetrics,
};
