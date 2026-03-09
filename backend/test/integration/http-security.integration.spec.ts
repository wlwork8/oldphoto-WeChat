import express from "express";
import request from "supertest";
import {
  createIpRateLimitMiddleware,
  createSecurityHeadersMiddleware,
} from "../../src/bootstrap/http-security";

function createTestApp(maxRequests = 2) {
  const app = express();
  app.use(createSecurityHeadersMiddleware(true));
  app.use(
    "/v1",
    createIpRateLimitMiddleware({
      windowMs: 60_000,
      max: maxRequests,
      skip: (req) => req.path === "/health",
    }),
  );

  app.get("/v1/health", (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.get("/v1/ping", (_req, res) => {
    res.status(200).json({ ok: true });
  });

  return app;
}

describe("http security middleware integration", () => {
  it("adds security headers on API response", async () => {
    const app = createTestApp();
    const response = await request(app).get("/v1/ping");

    expect(response.status).toBe(200);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["strict-transport-security"]).toContain("max-age=");
  });

  it("enforces rate limit and returns 429", async () => {
    const app = createTestApp(2);

    const first = await request(app).get("/v1/ping");
    const second = await request(app).get("/v1/ping");
    const third = await request(app).get("/v1/ping");

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
    expect(third.headers["retry-after"]).toBeDefined();
  });

  it("skips rate limit for /v1/health", async () => {
    const app = createTestApp(1);

    const first = await request(app).get("/v1/health");
    const second = await request(app).get("/v1/health");
    const third = await request(app).get("/v1/health");

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
  });
});
