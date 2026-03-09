# 老照片修复微信小程序（脚手架）

这个仓库已按你确认的方向生成：

- 小程序端：微信原生小程序
- 后端：NestJS + TypeScript
- 数据：MySQL 8 + Redis 7（Docker）
- 能力：上传、任务队列、修复任务、额度、按次付费骨架

## 目录结构

```text
.
├─ backend/            # NestJS API + queue worker
├─ miniapp/            # 微信小程序代码
├─ infra/sql/init.sql  # MySQL 初始化 SQL
└─ docker-compose.yml  # MySQL + Redis
```

## 0. 环境准备

- Node.js 20+
- npm 或 pnpm
- Docker Desktop
- 微信开发者工具

## 1. 启动 MySQL / Redis

```bash
docker compose up -d
```

## 2. 启动后端

```bash
cd backend
cp .env.example .env
npm install
npm run prisma:generate
npm run prisma:push
npm run start:dev
```

默认监听：`http://localhost:3000`

健康检查：`GET /v1/health`

## 3. 打开小程序

1. 用微信开发者工具打开 `miniapp/`
2. 修改 `miniapp/config/index.js` 中 `BASE_URL` 为你的后端地址
3. 运行并预览

## 4. 当前接口（已生成）

- `POST /v1/auth/wx-login`：微信登录（开发态会返回模拟 token）
- `POST /v1/upload/sts`：获取 OSS 上传策略（未配置 OSS 时返回本地直传信息）
- `POST /v1/upload/direct`：本地调试上传
- `POST /v1/tasks`：创建修复任务（消耗 1 次额度）
- `GET /v1/tasks/:taskId`：查询任务状态
- `GET /v1/credits/balance`：查询额度
- `GET /v1/invite/summary`：获取邀请码与邀请奖励汇总
- `POST /v1/invite/bind`：绑定上级邀请码（同一用户仅可绑定一次）
- `GET /v1/pay/products`：获取按次产品
- `POST /v1/pay/orders`：创建订单
- `POST /v1/pay/orders/:orderId/mock-paid`：开发态模拟支付成功
- `POST /v1/pay/wechat/notify`：微信支付回调骨架
- `POST /v1/moderation/check`：审核占位接口

## 5. 注意事项（首版骨架）

- `RESTORE_PROVIDER_ENDPOINT` 未配置时，任务会走 mock 结果（返回原图 URL）。
- 微信支付 v3 真实签名验签、阿里云 STS、阿里云图片审核 SDK 目前是占位骨架，需要你填真实凭据后接入。
- 鉴权采用简化版 `x-user-id` 请求头（方便前期联调），正式上线建议替换成 JWT + 会话校验。
