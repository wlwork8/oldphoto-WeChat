# 小程序接口环境切换说明

不要再手改 `miniapp/config/index.js`。

统一用命令显式设置目标环境（会写入 `miniapp/config/target-env.js`）：

```bash
node miniapp/config/set-target-env.cjs development
node miniapp/config/set-target-env.cjs staging
node miniapp/config/set-target-env.cjs production
```

环境含义：

- `development`：本地联调（`http://127.0.0.1:3000/v1`，仅开发者工具可用）。
- `staging`：预发 HTTPS 域名。
- `production`：正式 HTTPS 域名。

发布前检查：

```bash
node miniapp/config/assert-release-config.cjs
```

该检查会强制要求：

1. `TARGET_ENV` 必须是 `production`。
2. `BASE_URL` 必须是 HTTPS。
3. `BASE_URL` 不能是 `localhost/127.0.0.1`。

上线前还要确认：

1. `miniapp/config/index.js` 中的 production 域名已替换成真实域名。
2. 微信公众平台已配置对应 request/upload/download 合法域名。
3. 后端 `PUBLIC_BASE_URL` 与小程序 production 域名一致。
