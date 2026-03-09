# 小程序上线验收清单（技术 + 运营 + 回滚）

更新时间：2026-02-15
适用范围：`miniapp/` + `backend/`

## 1. 上线门禁（全部必须通过）

- [ ] 小程序发布环境为生产：`miniapp/config/target-env.js` 中 `TARGET_ENV="production"`。
- [ ] 小程序发布配置校验通过：
  - `node miniapp/config/assert-release-config.cjs`
- [ ] 后端质量门禁通过：
  - `cd backend`
  - `npm run lint`
  - `npm run build`
  - `npm run test`
  - `npm audit --omit=dev`
- [ ] 生产配置安全校验通过（至少人工核对）：
  - `ALLOW_DEV_MOCK=false`
  - `ENABLE_DEV_PAY=false`
  - `AUTH_TOKEN_SECRET` 为高强度随机值
  - `WECHAT_PAY_NOTIFY_STRICT_VERIFY=true`
- [ ] 敏感信息不在仓库中（特别是 `.env.local`、证书私钥、云厂商 key）。

## 2. 核心链路验收（冒烟）

- [ ] 登录：小程序可正常微信登录，接口无 401 循环。
- [ ] 上传：JPG/PNG/WEBP 可上传，非图片/伪造扩展名被拒绝。
- [ ] 任务：可创建任务并成功出图；失败时有明确错误和次数回滚。
- [ ] 支付：
  - [ ] 下单成功
  - [ ] 回调验签成功
  - [ ] 订单仅入账一次（同一订单重复回调不重复加次）
- [ ] 历史记录：结果可查看、可下载、可删除。

## 3. 运营准备（上线当天前完成）

- [ ] 域名与证书：
  - 小程序 request/upload/download 合法域名已配置
  - HTTPS 证书有效期覆盖上线窗口
- [ ] 值班与告警：
  - 明确上线窗口负责人、回滚负责人
  - 建立告警接收群（至少后端错误、支付回调失败、审核服务异常）
- [ ] 数据备份：
  - MySQL 全量备份完成
  - Redis 快照策略确认

## 4. 回滚预案（必须提前演练）

- [ ] 小程序回滚：
  - 保留上一版可立即回退的提审包/版本号
- [ ] 后端回滚：
  - 保留上一稳定镜像 tag
  - 明确一键回滚命令和负责人
- [ ] 配置回滚：
  - 关键环境变量快照已存档
  - 支付与审核相关密钥版本可快速切换
- [ ] 数据回滚策略：
  - 明确“仅代码回滚”与“数据纠偏”流程分界

## 5. 上线结论模板

- 结论：`GO` / `NO-GO`
- 阻断项：`0` / `>0`（列出编号）
- 风险接受项：列出负责人 + 截止修复日期
- 实际发布时间（北京时间）：`YYYY-MM-DD HH:mm`
- 值班时段：`YYYY-MM-DD HH:mm ~ HH:mm`
