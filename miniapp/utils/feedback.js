function formatFenToYuanText(amountFen) {
  const fen = Number(amountFen);
  if (!Number.isFinite(fen) || fen <= 0) {
    return "9.9";
  }

  const yuan = fen / 100;
  if (Number.isInteger(yuan)) {
    return String(yuan);
  }
  return yuan.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function getWxErrorMessage(error) {
  if (!error) {
    return "";
  }
  if (typeof error.errMsg === "string" && error.errMsg.trim()) {
    return error.errMsg.trim();
  }
  if (typeof error.message === "string" && error.message.trim()) {
    return error.message.trim();
  }
  return String(error);
}

function trimForModal(text, maxLen = 90) {
  const raw = String(text || "");
  if (raw.length <= maxLen) {
    return raw;
  }
  return `${raw.slice(0, maxLen)}...`;
}

module.exports = {
  formatFenToYuanText,
  getWxErrorMessage,
  trimForModal,
};
