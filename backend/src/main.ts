import { mkdirSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import type { Response } from "express";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import {
  captureRawBody,
  createIpRateLimitMiddleware,
  createSecurityHeadersMiddleware,
  getDefaultApiRateLimitMax,
  getDefaultApiRateLimitWindowMs,
  parseBodyLimit,
  parseBooleanEnv,
  parsePort,
  parsePositiveInteger,
  type RawBodyRequest,
} from "./bootstrap/http-security";

async function bootstrap(): Promise<void> {
  const nodeEnv = (process.env.NODE_ENV ?? "development").toLowerCase();
  const isProductionLike = nodeEnv === "staging" || nodeEnv === "production";
  const app = await NestFactory.create(AppModule, {
    cors: true,
    bodyParser: false,
  });
  const expressApp = app.getHttpAdapter().getInstance() as express.Application;

  const trustProxy = parseBooleanEnv(process.env.TRUST_PROXY, false);
  if (trustProxy) {
    expressApp.set("trust proxy", 1);
  }
  expressApp.disable("x-powered-by");

  const bodyLimit = parseBodyLimit(process.env.API_BODY_LIMIT);
  app.use(createSecurityHeadersMiddleware(isProductionLike));
  app.use(
    express.json({
      limit: bodyLimit,
      verify: (req, res, buf) =>
        captureRawBody(req as RawBodyRequest, res as Response, buf),
    }),
  );
  app.use(
    express.urlencoded({
      limit: bodyLimit,
      extended: true,
      verify: (req, res, buf) =>
        captureRawBody(req as RawBodyRequest, res as Response, buf),
    }),
  );

  app.setGlobalPrefix("v1");
  const rateLimitWindowMs =
    parsePositiveInteger(process.env.API_RATE_LIMIT_WINDOW_MS) ??
    getDefaultApiRateLimitWindowMs();
  const rateLimitMax =
    parsePositiveInteger(process.env.API_RATE_LIMIT_MAX) ??
    getDefaultApiRateLimitMax();
  app.use(
    "/v1",
    createIpRateLimitMiddleware({
      windowMs: rateLimitWindowMs,
      max: rateLimitMax,
      skip: (req) => req.method === "OPTIONS" || req.path === "/health",
    }),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const uploadsDir = join(process.cwd(), "uploads");
  const uploadsLocalDir = join(uploadsDir, "local");
  mkdirSync(uploadsDir, { recursive: true });
  mkdirSync(uploadsLocalDir, { recursive: true });
  app.use("/uploads", express.static(uploadsDir));

  const port = parsePort(process.env.PORT) ?? 3000;
  const publicBaseUrl =
    process.env.PUBLIC_BASE_URL ?? `http://localhost:${port}`;
  if (isProductionLike && !publicBaseUrl.startsWith("https://")) {
    // eslint-disable-next-line no-console
    console.warn(
      `[config warning] PUBLIC_BASE_URL should be HTTPS in ${nodeEnv}. current=${publicBaseUrl}`,
    );
  }

  await app.listen(port);

  // eslint-disable-next-line no-console
  console.log(`Backend running on http://localhost:${port}`);
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error("Failed to bootstrap app", error);
  process.exit(1);
});
