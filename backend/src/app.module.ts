import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AppController } from "./app.controller";
import { AuthModule } from "./modules/auth/auth.module";
import { CreditsModule } from "./modules/credits/credits.module";
import { InviteModule } from "./modules/invite/invite.module";
import { ModerationModule } from "./modules/moderation/moderation.module";
import { PaymentsModule } from "./modules/payments/payments.module";
import { PrismaModule } from "./modules/prisma/prisma.module";
import { TasksModule } from "./modules/tasks/tasks.module";
import { UploadModule } from "./modules/upload/upload.module";
import { UserIdGuard } from "./common/guards/user-id.guard";
import { StorageModule } from "./modules/storage/storage.module";
import { AiModule } from "./modules/ai/ai.module";
import { ShareModule } from "./modules/share/share.module";

const backendDir = join(__dirname, "..");
const nodeEnv = resolveNodeEnv();
const envFilePath = [
  `.env.${nodeEnv}.local`,
  ".env.local",
  `.env.${nodeEnv}`,
  ".env",
  // Absolute fallbacks so env loading works no matter what CWD is.
  join(backendDir, `.env.${nodeEnv}.local`),
  join(backendDir, ".env.local"),
  join(backendDir, `.env.${nodeEnv}`),
  join(backendDir, ".env"),
];

function resolveNodeEnv(): string {
  const fromProcess = String(process.env.NODE_ENV || "").trim();
  if (fromProcess) {
    return fromProcess;
  }

  const candidates = [
    ".env.local",
    ".env",
    join(backendDir, ".env.local"),
    join(backendDir, ".env"),
  ];

  for (const filePath of candidates) {
    const fromFile = readNodeEnvFromFile(filePath);
    if (fromFile) {
      return fromFile;
    }
  }

  return "development";
}

function readNodeEnvFromFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) {
      return null;
    }

    const content = readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) {
        continue;
      }

      const separatorIndex = line.indexOf("=");
      if (separatorIndex < 0) {
        continue;
      }

      const key = line.slice(0, separatorIndex).trim();
      if (key !== "NODE_ENV") {
        continue;
      }

      const value = line.slice(separatorIndex + 1).trim();
      const normalized = value.replace(/^['"]|['"]$/g, "").trim();
      return normalized || null;
    }
  } catch {
    return null;
  }

  return null;
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath,
    }),
    PrismaModule,
    AuthModule,
    StorageModule,
    UploadModule,
    CreditsModule,
    InviteModule,
    ModerationModule,
    AiModule,
    ShareModule,
    TasksModule,
    PaymentsModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: UserIdGuard,
    },
  ],
})
export class AppModule {}
