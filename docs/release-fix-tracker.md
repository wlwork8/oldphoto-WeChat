# 上线修复跟踪清单

更新时间：2026-02-15
当前结论：暂不满足正式上线条件

状态说明：
- `OPEN`：未开始
- `IN_PROGRESS`：修复中
- `FIXED`：已改代码，待验证
- `VERIFIED`：已验证通过
- `WONT_FIX`：暂不修复（必须写明原因）

使用方式：
1. 先选一条问题。
2. 把 `Status` 从 `OPEN` 改成 `IN_PROGRESS`。
3. 代码改完后改成 `FIXED`，补充 `Fix commit`。
4. 自测/联调通过后改成 `VERIFIED`，补充 `Verification`。

---

## P0 阻断项（上线前必须全部 `VERIFIED`）

### [x] SEC-001 微信支付回调可被平铺字段绕过校验
- Status：`FIXED`
- 风险：攻击者可伪造支付成功并非法加次数。
- 证据：
  - `backend/src/modules/payments/payments.controller.ts:34`
  - `backend/src/modules/payments/payments.controller.ts:36`
  - `backend/src/modules/payments/payments.service.ts:210`
  - `backend/src/modules/payments/payments.service.ts:217`
  - `backend/src/modules/payments/payments.service.ts:246`
  - `backend/src/modules/payments/payments.service.ts:515`
  - `backend/src/modules/payments/payments.service.ts:546`
- 修复结果：
  - 已移除平铺字段直通入账路径，仅接受加密 `resource` 回调。
  - 保持“先验签、再解密、再处理业务字段”的顺序。
  - 增加回调时间窗校验与签名重放拦截。
  - 增加订单一致性校验（商户号、应用号、金额、币种、交易号）。
  - 增加同订单 `notify id` 重复回调拦截，避免重复处理。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] SEC-002 鉴权可通过 x-user-id 请求头伪造
- Status：`FIXED`
- 风险：攻击者可冒充任意用户。
- 证据：
  - `backend/src/common/guards/user-id.guard.ts:34`
  - `backend/src/common/guards/user-id.guard.ts:47`
  - `backend/src/modules/auth/auth-token.service.ts:29`
  - `backend/src/modules/auth/auth.service.ts:39`
  - `miniapp/utils/request.js:15`
- 修复结果：
  - 后端全局 Guard 已改为校验 `Authorization: Bearer <token>`，移除 `x-user-id` 信任路径。
  - 登录返回 token 改为服务端签发的 HS256 token（含 `sub/iat/exp/iss`）。
  - 小程序请求统一携带 `Authorization`，并持久化 `authToken`。
  - 小程序历史页 401 场景已改为基于 token 失效/缺失重试登录。
  - 新增环境变量：`AUTH_TOKEN_SECRET`、`AUTH_TOKEN_EXPIRES_IN_SEC`。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 和 node --check（修改的 miniapp js）均通过。`

### [x] SEC-003 inputKey 链路不安全（SSRF + 本地路径穿透风险）
- Status：`FIXED`
- 风险：服务端可能请求攻击者 URL，或读取非预期本地文件。
- 证据：
  - `backend/src/modules/tasks/dto/create-task.dto.ts:14`
  - `backend/src/modules/tasks/tasks.service.ts:47`
  - `backend/src/modules/storage/storage.service.ts:86`
  - `backend/src/modules/storage/storage.service.ts:87`
  - `backend/src/modules/storage/storage.service.ts:99`
  - `backend/src/modules/storage/storage.service.ts:195`
- 修复要求：
  - `inputKey` 只允许受控存储 key 格式。
  - 任务输入路径拒绝 `http(s)`。
  - 对 local/oss key 做标准化和前缀白名单限制。
- 修复结果：
  - 新增统一 key 规范化：仅允许受控前缀（任务输入仅 `local/`、`raw/`），拒绝 `http(s)`、`..`、反斜杠和非法字符。
  - `tasks.createTask` 在审核与入库前先标准化 `inputKey`，非法请求直接返回 `400`。
  - `storage.readObject` 取消对任意 URL 的 `fetch`，仅支持受控存储引用，消除 SSRF 面。
  - 本地文件路径解析增加标准化与子路径校验，阻断 `uploads` 目录穿透。
  - `public/media` 读取链路切换为复用统一规范化逻辑，避免入口校验不一致。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] SEC-004 工作区存在明文密钥与私钥证书文件
- Status：`VERIFIED`
- 风险：数据库、OSS、支付、模型服务等密钥泄露。
- 证据：
  - `backend/.env:5`
  - `backend/.env:17`
  - `backend/.env:37`
  - `backend/.env:44`
  - `backend/.env:55`
  - `backend/certs/wechatpay/apiclient_key.pem:1`
  - `backend/certs/wechatpay/apiclient_cert.pem:1`
- 修复要求：
  - 立即轮换已暴露密钥/证书。
  - 所有密钥迁移到安全的密钥管理或部署环境变量。
  - 仓库仅保留占位示例，不保留真实敏感值。
- 修复进展：
  - 仓库侧已完成脱敏：`backend/.env` 已替换为占位值，不再包含真实凭据。
  - 微信支付证书目录已清理真实 `pem/p12`，改为 `*.example.*` 示例文件。
  - 新增证书目录提交保护：`.gitignore` 忽略 `backend/certs/wechatpay/*`（仅放行说明和示例）。
  - 新增人工执行手册：`docs/sec-004-secret-rotation-guide.md`。
  - 按当前项目决策：暂不执行历史密钥轮换，维持现网配置运行。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 已完成仓库侧脱敏与证书文件清理；密钥轮换项按当前决策延期。`

---

## P1 高优先级（建议上线前完成）

### [x] REL-001 开发态支付开关易误开到线上
- Status：`VERIFIED`
- 风险：生产环境可能误返回 mock 支付参数。
- 证据：
  - `backend/src/modules/payments/payments.service.ts:107`
  - `backend/.env.example:51`
  - `miniapp/pages/wallet/index.js:115`
- 修复要求：
  - 默认 `ENABLE_DEV_PAY=false`。
  - `mock-paid` 接口增加环境与管理权限双重保护。
  - 加入生产启动自检：若 dev pay 开启则拒绝启动。
- 修复结果：
  - `ENABLE_DEV_PAY` 默认值已收紧为 `false`（`backend/.env.example` 及各环境示例同步更新）。
  - 新增 `DEV_PAY_ADMIN_USER_IDS` 管理员白名单，`mock-paid` 仅允许白名单用户调用。
  - `mock-paid` 新增环境限制：`production/staging` 一律拒绝调用。
  - 新增支付模块启动自检：`production/staging` 若检测到 `ENABLE_DEV_PAY=true`，服务启动直接失败。
  - `createOrder` 在 dev pay 模式下也会执行管理员校验，避免非管理员创建 mock 支付订单。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 已核对默认配置与代码保护项（ENABLE_DEV_PAY 默认 false、mock-paid 生产/预发禁用、启动自检存在），并执行 backend npm run build 通过。`

### [x] REL-002 开发态 mock 登录/审核默认值偏不安全
- Status：`FIXED`
- 风险：线上可能回退到弱校验 mock 行为。
- 证据：
  - `backend/src/modules/auth/auth.service.ts:50`
  - `backend/src/modules/moderation/moderation.service.ts:74`
  - `backend/src/modules/moderation/moderation.service.ts:220`
  - `backend/.env.example:8`
- 修复要求：
  - 默认 `ALLOW_DEV_MOCK=false`。
  - 生产环境显式策略校验，启动阶段失败即阻断。
- 修复结果：
  - `ALLOW_DEV_MOCK` 默认值已收紧为 `false`（`backend/.env.example`、`backend/.env.development.example`）。
  - `AuthService` 启动时新增策略校验：`production/staging` 若检测到 `ALLOW_DEV_MOCK=true`，服务启动直接失败。
  - `ModerationService` 启动时新增策略校验：`production/staging` 若检测到 `ALLOW_DEV_MOCK=true`，服务启动直接失败。
  - 登录链路的 mock 兜底改为依赖服务启动时固化的 `ALLOW_DEV_MOCK` 配置，避免误读默认开放。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] REL-003 AI 服务存在 mock 修复回退
- Status：`FIXED`
- 风险：看似成功，实际未走真实服务。
- 证据：
  - `backend/src/modules/ai/ai.service.ts:35`
  - `backend/src/modules/ai/ai.service.ts:58`
  - `backend/src/modules/ai/ai.service.ts:408`
- 修复要求：
  - 生产环境禁用 mock 回退，配置缺失要明确失败。
  - 增加 provider 就绪检测接口或启动校验。
- 修复结果：
  - `AiService` 启动时新增策略校验：`production/staging` 若 `ALLOW_DEV_MOCK=true`，服务启动直接失败。
  - `AiService` 启动时新增 provider 配置校验：`production/staging` 必须至少配置 `GOOGLE_GENAI_API_KEY` 或 `RESTORE_PROVIDER_ENDPOINT`，否则启动失败。
  - `restorePhoto` 在无 provider 配置时不再默认静默回退；仅在非生产环境且 `ALLOW_DEV_MOCK=true` 时才允许 mock 回退。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] SEC-005 直传接口缺少严格文件类型/内容校验
- Status：`FIXED`
- 风险：可能上传非图片或恶意内容。
- 证据：
  - `backend/src/modules/upload/upload.controller.ts:48`
  - `backend/src/modules/upload/upload.controller.ts:65`
  - `backend/src/modules/upload/upload.controller.ts:122`
  - `backend/src/modules/upload/upload.controller.ts:166`
- 修复要求：
  - 增加 MIME + 扩展名白名单校验。
  - 增加文件魔数校验（图片签名）。
  - 明确拒绝非图片文件。
- 修复结果：
  - `upload/direct` 增加扩展名白名单：仅允许 `.jpg/.jpeg/.png/.webp`。
  - `upload/direct` 增加 MIME 白名单：仅允许 `image/jpeg`、`image/png`、`image/webp`。
  - 增加扩展名与 MIME 一致性校验，不一致直接拒绝。
  - 文件落盘后新增魔数校验（JPEG/PNG/WEBP 签名），内容与声明类型不一致直接拒绝。
  - 校验失败时会清理已落盘文件，避免残留恶意文件。
  - 新增任务创建前统一图片签名校验：即使走 OSS 直传链路，也会在 `POST /tasks` 阶段拒绝非图片或伪造扩展名文件。
  - 小程序 OSS 对象 key 后缀改为跟随源文件扩展名，避免固定 `.jpg` 导致格式识别偏差。
  - 小程序上传前新增扩展名白名单拦截：`.msi/.txt` 等非图片文件会在客户端直接拒绝，并提示仅支持 JPG/PNG/WEBP。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] OPS-001 小程序环境目标硬编码
- Status：`FIXED`
- 风险：发布构建时容易连错后端环境。
- 证据：
  - `miniapp/config/index.js:1`
  - `miniapp/config/target-env.js:1`
  - `miniapp/config/set-target-env.cjs:1`
  - `.github/workflows/miniapp-release-guard.yml:1`
- 修复要求：
  - 改为发布流程显式传入环境。
  - CI 增加校验，阻止非 production 目标发布。
- 修复结果：
  - `miniapp/config/index.js` 移除硬编码环境，改为读取 `miniapp/config/target-env.js`。
  - 新增 `miniapp/config/set-target-env.cjs`，发布前必须显式设置 `development|staging|production`。
  - 新增 `miniapp/config/assert-release-config.cjs`，发布校验强制 `TARGET_ENV=production` 且生产 `BASE_URL` 必须 HTTPS 且非 localhost。
  - 新增 CI 工作流 `.github/workflows/miniapp-release-guard.yml`，发布任务中非 production 目标直接失败。
  - 补充使用文档：`miniapp/config/ENV_USAGE.md`。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 本地执行 node miniapp/config/set-target-env.cjs production + node miniapp/config/assert-release-config.cjs 通过；切回 development 后校验按预期失败（阻断生效）。`

### [x] OPS-002 DevTools 项目配置不够上线安全
- Status：`FIXED`
- 风险：弱域名校验、source map 泄露风险。
- 证据：
  - `miniapp/project.config.json:8`
  - `miniapp/project.config.json:15`
- 修复要求：
  - 发布配置开启 `urlCheck`。
  - 发布包关闭 source map 上传。
  - 本地开发与发布配置分离。
- 修复结果：
  - 发布基线配置已固化：`miniapp/project.config.json` 设置 `urlCheck=true`。
  - 发布基线配置已固化：`miniapp/project.config.json` 设置 `uploadWithSourceMap=false`。
  - 保留 `miniapp/project.private.config.json` 作为本地开发机私有配置（不入库），与发布基线分离。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 已核对 miniapp/project.config.json 关键项：urlCheck=true、uploadWithSourceMap=false。`

### [x] LEG-001 隐私政策联系方式疑似错误
- Status：`FIXED`
- 风险：合规联系方式无效。
- 证据：
  - `miniapp/pages/privacy/index.wxml:67`（已删除）
- 修复要求：
  - 修正邮箱地址并复核隐私政策文本。
- 修复结果：
  - 按产品决策，移除小程序本地隐私政策页面，统一采用微信公众平台线上隐私政策。
  - 已从路由中移除 `pages/privacy/index`（`miniapp/app.json`）。
  - 已删除本地隐私页文件：`miniapp/pages/privacy/index.js`、`miniapp/pages/privacy/index.json`、`miniapp/pages/privacy/index.wxml`、`miniapp/pages/privacy/index.wxss`。
  - 已删除未再使用的本地隐私同意缓存工具：`miniapp/utils/privacy.js`。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 已执行引用扫描，未发现 `pages/privacy` 或 `utils/privacy` 残留引用。`

### [x] REL-004 支付成功入账并发幂等风险
- Status：`FIXED`
- 风险：同一订单在并发通知/主动确认下可能出现重复加次数风险。
- 证据：
  - `backend/src/modules/payments/payments.service.ts:621`
  - `backend/src/modules/payments/payments.service.ts:630`
  - `backend/src/modules/payments/payments.service.ts:647`
- 修复结果：
  - `markOrderPaid` 改为基于订单状态的原子跃迁：仅允许一次 `status != paid -> paid`。
  - 只有成功完成状态跃迁的事务才会执行积分入账逻辑。
  - 后续并发请求会命中 `alreadyPaid=true` 快速返回，避免重复发放。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build、npm run test 通过。`

### [x] SEC-006 staging 环境允许 AUTH_TOKEN_SECRET 回退默认值
- Status：`FIXED`
- 风险：预发环境可能误用默认开发密钥，导致鉴权强度下降。
- 证据：
  - `backend/src/modules/auth/auth-token.service.ts:152`
  - `backend/src/modules/auth/auth-token.service.ts:157`
- 修复结果：
  - `AuthTokenService` 配置校验已收紧：`production` 与 `staging` 都必须显式配置 `AUTH_TOKEN_SECRET`。
  - 未配置时直接抛错阻断启动，不再回退到内置开发密钥。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] OPS-004 当前发布目标环境非 production
- Status：`VERIFIED`
- 风险：发布校验会失败，无法进入正式提审/发布流程。
- 证据：
  - `miniapp/config/target-env.js:6`
  - `miniapp/config/assert-release-config.cjs:29`
- 修复结果：
  - 已执行 `node miniapp/config/set-target-env.cjs production`，将当前目标环境切换为 `production`。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 node miniapp/config/assert-release-config.cjs 通过。`

---

## P2 建议项（建议上线前完成，至少要有计划）

### [x] OPS-003 缺少限流与基础安全中间件基线
- Status：`FIXED`
- 风险：接口更容易被滥用和流量冲击。
- 证据：
  - `backend/src/main.ts:80`
  - `backend/src/main.ts:100`
  - `backend/src/main.ts:167`
  - `backend/.env.example:11`
- 修复要求：
  - 增加 API 限流、请求体大小策略和安全响应头。
- 修复结果：
  - `main.ts` 新增基础安全响应头中间件（`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`，生产/预发附加 `Strict-Transport-Security`）。
  - 关闭 `X-Powered-By` 暴露，并新增 `TRUST_PROXY` 开关以适配反向代理场景下的真实客户端 IP 识别。
  - 新增 `/v1` 维度 IP 限流中间件（可配置窗口与阈值，自动返回 `429`，带 `Retry-After` 与 `X-RateLimit-*` 响应头），豁免 `OPTIONS` 与 `/v1/health`。
  - 改为手动注册 body parser，并增加统一请求体大小限制策略（`API_BODY_LIMIT`），同时保留支付回调 `rawBody` 捕获能力。
  - 环境模板补充限流/体积配置：`API_BODY_LIMIT`、`API_RATE_LIMIT_WINDOW_MS`、`API_RATE_LIMIT_MAX`、`TRUST_PROXY`（`backend/.env.example` 与各环境 example 同步）。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run build 通过。`

### [x] QA-001 后端缺少自动化测试/lint 命令
- Status：`FIXED`
- 风险：快速迭代时更易引入回归。
- 证据：
  - `backend/package.json:6`
  - `.github/workflows/backend-quality-gate.yml:1`
  - `backend/test/unit/http-security.spec.ts:1`
  - `backend/test/integration/http-security.integration.spec.ts:1`
- 修复要求：
  - 增加 `lint`、单元/集成测试脚本和基础 CI 门禁。
- 修复结果：
  - 新增 `lint`、`test:unit`、`test:integration`、`test` 脚本（`backend/package.json`）。
  - 新增 ESLint 基础配置（`backend/.eslintrc.cjs`），覆盖后端 `src` 与 `test` 目录。
  - 新增 Jest 配置（`backend/jest.config.cjs`）。
  - 新增单元测试：`backend/test/unit/http-security.spec.ts`（配置解析与校验函数）。
  - 新增集成测试：`backend/test/integration/http-security.integration.spec.ts`（安全响应头与限流行为）。
  - 新增 CI 质量门禁：`.github/workflows/backend-quality-gate.yml`，在 PR/Push 执行 `npm ci -> lint -> build -> test:unit -> test:integration`。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 本地执行 backend npm run lint、npm run build、npm run test:unit、npm run test:integration 全部通过。`

### [x] SEC-007 后端依赖存在已知安全漏洞（npm audit）
- Status：`VERIFIED`
- 风险：传递依赖漏洞可能被利用（原型污染 / DoS），影响服务稳定性与安全基线。
- 证据：
  - `backend/package.json:44`
  - `backend/package-lock.json:1`
- 修复结果：
  - 新增 `overrides` 强制依赖收敛到安全版本：
    - `lodash@4.17.23`
    - `js-yaml@4.1.1`
    - `qs@6.15.0`
  - 避免通过 `npm audit fix --force` 触发 `@nestjs/swagger` 大版本升级，降低兼容性风险。
  - `backend-quality-gate` 已增加 `npm audit --omit=dev` 步骤，防止后续 PR 回归。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm audit --omit=dev 显示 0 vulnerabilities；并执行 npm run lint、npm run build、npm run test 全部通过。`

### [x] REL-005 图片审核误杀过高（review 被当作拦截）
- Status：`FIXED`
- 风险：正常图片可能被大量误判拒绝，导致任务创建失败（`POST /tasks 400`）。
- 证据：
  - `backend/src/modules/moderation/moderation.service.ts:236`
  - `backend/src/modules/moderation/moderation.service.ts:257`
  - `backend/.env.local:30`
- 修复结果：
  - 阿里审核结果仅将 `suggestion=block` 视为拦截；`suggestion=review` 默认放行，降低误杀。
  - 新增开关 `ALIYUN_IMAGEAUDIT_REVIEW_AS_BLOCK`，可按环境切换策略（`true` 时 review 也拦截）。
  - 环境模板已补充该开关，默认 `false`（`backend/.env.example`、`backend/.env.development.example`）。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run lint 与 npm run build 通过。`

### [x] REL-006 图片审核拦截来源不透明（排障困难）
- Status：`FIXED`
- 风险：线上出现“审核未通过”时无法快速区分阿里/Google及具体场景，排障成本高。
- 证据：
  - `backend/src/modules/moderation/moderation.service.ts:195`
  - `backend/src/modules/moderation/moderation.service.ts:458`
  - `backend/.env.example:46`
- 修复结果：
  - 新增调试开关 `ALIYUN_IMAGEAUDIT_DEBUG_REASON`（默认 `false`）。
  - 开启后，审核拒绝信息会附带来源细节：
    - 阿里：`provider=aliyun scene/suggestion/rate`
    - Google：`provider=google adult/violence/racy`
  - 默认关闭，避免在正式环境暴露过多审核细节。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run lint 与 npm run build 通过。`

### [x] REL-007 修复任务“成功但无有效输出”风险
- Status：`FIXED`
- 风险：上游模型/供应商未返回有效结果时，任务可能被误标记为成功，前端表现为修复前后几乎一致。
- 证据：
  - `backend/src/modules/tasks/task-processor.service.ts:52`
  - `backend/src/modules/tasks/tasks.service.ts:166`
  - `backend/src/modules/tasks/tasks.controller.ts:6`
- 修复结果：
  - 任务处理新增有效输出校验：若无 `outputKey/outputUrl`，直接判失败并触发原有退款逻辑。
  - 新增“原图引用回传”拦截：若结果引用与输入 key/url 相同，直接判失败。
  - 任务查询与列表返回增加 `provider/providerJobId` 字段，便于线上定位实际修复通道。
- Fix commit：`N/A（当前工作区改动）`
- Verification：`2026-02-15 执行 backend npm run lint 与 npm run build 通过。`
