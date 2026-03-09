# SEC-004 密钥轮换与重配步骤（你需要执行）

更新时间：2026-02-15

## 目标
- 让仓库不再保留任何真实密钥/证书。
- 让线上和本地都改为“部署环境变量 + 外部密钥文件”方式。
- 轮换已暴露凭据，旧凭据全部失效。

## 1. 先轮换（按顺序）
1. 阿里云 `AccessKey`（OSS / ImageAudit）
2. Google API Key（`GOOGLE_GENAI_API_KEY`、`GOOGLE_IMAGEAUDIT_API_KEY`）
3. 微信小程序 `AppSecret`（`WECHAT_MP_APP_SECRET`）
4. 微信支付 `APIv3 Key`、商户私钥/证书、公钥（或平台证书）
5. 数据库账号密码（`DATABASE_URL`）
6. 业务 Token 密钥（`AUTH_TOKEN_SECRET`）

## 2. 每类密钥的详细操作

### 2.1 阿里云 AccessKey
1. 登录阿里云控制台 -> RAM -> 用户。
2. 给当前服务账号新建一对 AccessKey（最小权限策略）。
3. 更新部署环境变量：
   - `ALIYUN_OSS_ACCESS_KEY_ID`
   - `ALIYUN_OSS_ACCESS_KEY_SECRET`
   - `ALIYUN_IMAGEAUDIT_ACCESS_KEY_ID`
   - `ALIYUN_IMAGEAUDIT_ACCESS_KEY_SECRET`
4. 重启后端服务验证上传/审核正常。
5. 删除旧 AccessKey（不要只“禁用”，直接删除）。

### 2.2 Google API Key
1. 到 Google Cloud Console 为 GenAI / Vision 分别新建 Key。
2. 给 Key 加限制：
   - API 限制：仅允许所需 API。
   - 应用限制：仅允许你的服务端出口 IP。
3. 更新：
   - `GOOGLE_GENAI_API_KEY`
   - `GOOGLE_IMAGEAUDIT_API_KEY`
4. 验证成功后删除旧 Key。

### 2.3 微信小程序 AppSecret
1. 登录微信公众平台（小程序）-> 开发管理 -> 开发设置。
2. 重置 AppSecret。
3. 更新 `WECHAT_MP_APP_SECRET`，并重启后端。
4. 用真机重新登录一次，确认 `/v1/auth/wx-login` 正常。

### 2.4 微信支付密钥与证书
1. 登录微信商户平台 v3，重置 `APIv3 Key`。
2. 下载新的商户证书/私钥包（`apiclient_key.pem` 等）。
3. 公钥模式或平台证书模式二选一（建议固定一种）：
   - 公钥模式：更新 `WECHATPAY_PUBLIC_KEY_ID` + `WECHATPAY_PUBLIC_KEY_PATH`
   - 平台证书模式：更新 `WECHATPAY_PLATFORM_CERT_SERIAL_NO` + `WECHATPAY_PLATFORM_CERT_PATH`
4. 更新环境变量：
   - `WECHATPAY_API_V3_KEY`
   - `WECHATPAY_MCH_CERT_SERIAL_NO`
   - `WECHATPAY_MCH_PRIVATE_KEY_PATH`
   - 以及上面的公钥/平台证书对应变量
5. 证书文件放到仓库外（推荐）：
   - `/run/secrets/wechatpay/apiclient_key.pem`
   - `/run/secrets/wechatpay/pub_key.pem` 或 `/run/secrets/wechatpay/platform_cert.pem`
6. 发起一笔沙箱/小额真实支付，确认回调验签成功。

### 2.5 数据库密码
1. 新建 DB 用户或修改当前用户密码。
2. 更新 `DATABASE_URL`。
3. 重启后验证任务创建、支付订单、登录等核心链路。
4. 回收旧密码权限。

### 2.6 AUTH_TOKEN_SECRET
1. 生成强随机密钥（至少 64 字符）：
   ```powershell
   [Convert]::ToBase64String((1..64 | ForEach-Object { Get-Random -Maximum 256 }))
   ```
2. 更新 `AUTH_TOKEN_SECRET` 并重启后端。
3. 让客户端重新登录（旧 token 会失效，属预期行为）。

## 3. 部署配置（必须）
1. 不要把真实密钥写回仓库文件。
2. 在部署平台配置真实环境变量（例如 Docker/K8s/云托管 Secret）。
3. 微信支付证书使用“挂载文件 + PATH 变量”方式，不走仓库文件。

## 4. 本地联调配置（如需）
1. 复制 `backend/.env.example` 到你本机的 `backend/.env`。
2. 仅在本机填真实值，禁止通过 IM/截图传播。
3. 本地证书放到仓库外目录，`*.pem` 不进仓库。

## 5. 完成判定（验收）
- [ ] 所有旧密钥已删除/失效。
- [ ] 线上环境变量已更新并重启。
- [ ] 支付下单 + 回调、上传、任务创建、微信登录均通过。
- [ ] 仓库内 `backend/.env` 与 `backend/certs/wechatpay` 无真实密钥。
