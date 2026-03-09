# 支付链路性能优化清单

更新时间：2026-03-09
适用范围：`miniapp/` + `backend/`
当前状态：Phase 0 观测埋点版本已实现；Phase 1 已实现；Phase 2 客户端预创建版本已实现；Phase 3 客户端预下载版本已实现；Phase 4 客户端能力缓存版本已实现；Phase 5 登录复用与状态提示版本已实现，待人工验收

## 目标

- 支付按钮点击后，尽可能接近“秒调起”微信支付面板。
- 支付成功后，尽可能快地进入图片保存流程。
- 优化过程中不牺牲现有支付成功率，不破坏旧后端兼容。
- 每完成一项就打勾，再继续下一项，避免一次性改动过大。

## 状态说明

- `[ ]` 未开始
- `[x]` 已完成

## 当前瓶颈总结

### 支付前等待

当前流程：

`点击支付按钮 -> ensureLogin -> createOrderCompat -> backend createOrder -> backend 向微信支付预下单 -> wx.requestPayment`

已确认的耗时来源：

- 前端会先执行 `ensureLogin`，登录态不稳时会额外等待。
- `createOrderCompat` 为兼容旧后端，可能先发一次新格式，再回退一次旧格式。
- 后端 `createOrder` 会同步请求微信支付 JSAPI 预下单接口，拿到 `prepay_id` 后前端才能真正调起支付。

### 支付后等待

当前流程：

`支付成功 -> confirmOrderPaidCompat -> backend confirmOrder -> backend 向微信查单 -> markTaskUnlocked -> downloadFile/saveImageToPhotosAlbum`

已确认的耗时来源：

- 前端 `confirmOrderPaid` 默认最多重试 4 次，间隔固定为 `1200ms`。
- 后端 `confirmOrder` 在本地订单未到账时，会主动向微信再查一次订单状态。
- 历史记录页在解锁成功后，仍会重新下载一次结果图再保存。

## 执行顺序

按下面顺序推进，不跳步：

1. 先做耗时观测，拿到真实基线。
2. 再去掉“支付成功后”的轮询等待。
3. 再优化“点击支付后”的调起速度。
4. 再优化“支付成功后”的图片下载速度。
5. 最后再清理兼容回退带来的额外请求。

---

## Phase 0：基线观测

目标：先量化每一段到底慢在哪里，避免盲改。

- [x] 前端增加支付链路耗时埋点。
- [x] 前端记录以下耗时：
  - `tap_pay_to_create_order_ms`
  - `create_order_to_request_payment_ms`
  - `payment_success_to_confirm_ms`
  - `confirm_to_unlock_ms`
  - `unlock_to_download_ms`
  - `download_file_ms`
- [x] 后端增加支付链路关键日志。
- [x] 后端记录以下耗时：
  - `create_order_total_ms`
  - `wechat_prepay_ms`
  - `confirm_order_total_ms`
  - `wechat_query_order_ms`
- [x] 区分首页和历史记录页各自的性能表现。

验收标准：

- [ ] 能清楚回答“支付前最慢的是哪一步”。
- [ ] 能清楚回答“支付后最慢的是哪一步”。
- [ ] 能区分是网络问题、微信侧耗时，还是前后端串行逻辑导致。

涉及文件：

- `miniapp/pages/index/index.js`
- `miniapp/pages/history/index.js`
- `miniapp/utils/payment.js`
- `backend/src/modules/payments/payments.service.ts`

---

## Phase 1：去掉支付成功后的前端轮询

目标：支付成功后，不再由前端固定等待多轮轮询。

- [x] 新增或调整后端“支付解锁”链路。
- [x] 后端在一次请求内完成以下动作：
  - 校验订单归属
  - 校验订单是否已支付
  - 必要时主动向微信查询订单状态
  - 成功后直接完成任务解锁
- [x] 前端支付成功后，不再先调用 `confirmOrderPaidCompat` 再调用 `markTaskUnlocked`。
- [x] 前端改为直接调用“支付解锁”接口。
- [x] 保留旧后端兼容策略，避免现网灰度期间直接失败。

验收标准：

- [ ] 支付成功后，不再出现固定 `1.2s` 的轮询等待。
- [ ] 首页和历史记录页在支付成功后都能更快进入保存流程。
- [ ] 支付成功率不下降，历史记录页和首页都通过联调。

涉及文件：

- `backend/src/modules/tasks/tasks.controller.ts`
- `backend/src/modules/tasks/tasks.service.ts`
- `backend/src/modules/payments/payments.service.ts`
- `miniapp/pages/index/index.js`
- `miniapp/pages/history/index.js`
- `miniapp/utils/api.js`
- `miniapp/utils/payment.js`

---

## Phase 2：预创建订单，提升支付调起速度

目标：把创建订单和微信预下单这段等待，从“点按钮后”前移到“弹窗打开后”。

- [x] 用户打开解锁弹窗时，后台预创建订单。
- [x] 前端缓存当前任务的可用 `orderId/payParams`。
- [x] 点击支付按钮时优先复用已创建订单。
- [ ] 后端 `createOrder` 改为幂等或可复用 pending order。
- [x] 增加过期订单处理策略，避免产生过多废单。

验收标准：

- [ ] 用户点击支付按钮后，微信支付面板明显更快出现。
- [ ] 重复打开弹窗不会重复创建大量 pending order。
- [ ] 首页和历史记录页都使用同一套预创建逻辑。

涉及文件：

- `backend/src/modules/payments/payments.service.ts`
- `miniapp/pages/index/index.js`
- `miniapp/pages/history/index.js`
- `miniapp/utils/api.js`

---

## Phase 3：预下载待保存图片，提升支付成功后的保存速度

目标：支付成功后尽量不再临时下载图片。

- [x] 历史记录页打开解锁弹窗时，提前预下载当前结果图。
- [x] 首页继续复用现有结果图本地缓存能力。
- [x] 支付成功或分享解锁成功后，优先直接使用本地临时文件保存。
- [x] 只预下载当前正在解锁的那一张图，不全量预下载历史列表。
- [x] 增加失败回退：预下载失败时仍可走原有下载保存流程。

验收标准：

- [ ] 历史记录页支付成功后，保存动作明显更快。
- [ ] 首页保存速度不回退。
- [ ] 不出现明显的额外流量浪费或内存问题。

涉及文件：

- `miniapp/pages/history/index.js`
- `miniapp/pages/index/index.js`

---

## Phase 4：清理兼容回退带来的额外请求

目标：减少“先试错再回退”的多余网络开销。

- [x] 增加后端能力缓存或能力接口。
- [x] 前端在启动或首次请求时确定后端支持的能力：
  - 是否支持 `taskId`
  - 是否支持 `orderId`
  - 是否支持 `confirm` 接口
- [x] 一旦确认是旧后端，后续本次会话不再重复试错。
- [x] 兼容逻辑保留，但减少重复探测次数。

验收标准：

- [ ] 旧后端环境下，同一次会话只探测一次兼容能力。
- [ ] 支付前后都不再重复出现“新格式失败后再发旧格式”的额外开销。

涉及文件：

- `miniapp/utils/payment.js`
- `miniapp/utils/api.js`
- `miniapp/app.js`

---

## Phase 5：登录态与细节体验微调

目标：进一步抹平小的等待感，让体验更顺。

- [x] 复核 `ensureLogin` 时机，尽量在页面展示前就把登录态准备好。
- [x] 如果需要，给支付按钮增加“预处理中”更明确的状态提示。
- [x] 优化支付成功后的文案反馈，让用户知道系统正在处理哪一步。
- [x] 复核首页与历史记录页的体验一致性。
- [ ] 对关键错误提示做细化，便于排障。

验收标准：

- [ ] 用户对“点击后没反应”的体感下降。
- [ ] 首页与历史记录页的解锁和保存体验一致。
- [ ] 出错时能快速区分登录问题、支付问题、解锁问题、下载问题。

---

## 每阶段完成后必须做的验证

- [ ] `backend`: `npm run test:unit`
- [ ] `backend`: `npm run test:integration`
- [ ] `backend`: `npm run build`
- [ ] `miniapp`: 对修改过的 JS 执行 `node --check`
- [ ] 小程序开发者工具手工验证首页支付链路
- [ ] 小程序开发者工具手工验证历史记录页支付链路
- [ ] 验证分享解锁链路未被影响

---

## 备注

- 当前不要同时推进多个 Phase。
- 推荐一次只做一个 Phase，做完就联调、打勾、再进入下一项。
- 如果中途发现现网后端和本地后端版本不一致，优先补齐兼容策略，再继续优化。

---

## 已知风险（当前暂不处理）

### 风险：未解锁高清图存在被绕过下载的可能

现状：

- 当前后端仍会向前端返回真实结果图地址或可推导出的资源引用。
- 首页与历史记录页主要依赖前端按钮流程来限制“支付后保存高清图”。
- 从严格安全视角看，熟悉开发者工具、抓包或资源地址提取的用户，理论上可能绕过支付流程直接拿到结果图。

当前决定：

- 暂不在本轮优化中处理该问题。

暂缓原因：

- 当前产品形态是微信小程序，主要面向普通用户。
- 业务侧判断当前用户群体中，主动使用开发者工具或抓包绕过下载的概率较低。
- 当前阶段更优先保障支付、保存、分享解锁和整体体验的稳定性与流畅度。

后续何时重新提升优先级：

- 出现用户绕过支付下载高清图的实际案例。
- 出现结果图被批量传播、倒卖或社群分享绕过方法。
- 用户规模扩大后，支付转化和资源保护的重要性明显上升。

建议后续修复方向：

- 将“预览图”和“高清图”做服务端分离。
- 未解锁状态下不再向前端暴露真实高清资源地址。
- 已解锁后再返回短时有效的受控下载地址或通过鉴权接口下载。
