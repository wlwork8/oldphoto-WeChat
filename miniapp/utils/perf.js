const logger = require("./logger");

function createPerfTrace(scene, context = {}) {
  const startedAt = Date.now();
  let previousAt = startedAt;

  function mark(step, extra = {}) {
    const now = Date.now();
    logger.info(`[perf ${scene}]`, {
      step,
      totalMs: now - startedAt,
      stepMs: now - previousAt,
      ...context,
      ...extra,
    });
    previousAt = now;
  }

  return {
    mark,
  };
}

module.exports = {
  createPerfTrace,
};
