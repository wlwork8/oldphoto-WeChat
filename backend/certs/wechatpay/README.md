# 微信支付证书目录说明

此目录禁止提交真实密钥和证书。

## 约定
- 真实文件请放在仓库外部（推荐：`/run/secrets/wechatpay/`）。
- 如需本地调试，可在本机放置真实文件，但不要提交到仓库。
- 仓库仅保留 `*.example.*` 示例文件与本说明文档。

## 推荐环境变量映射
- `WECHATPAY_MCH_PRIVATE_KEY_PATH=/run/secrets/wechatpay/apiclient_key.pem`
- `WECHATPAY_PLATFORM_CERT_PATH=/run/secrets/wechatpay/platform_cert.pem`
- `WECHATPAY_PUBLIC_KEY_PATH=/run/secrets/wechatpay/pub_key.pem`

## 文件用途
- `apiclient_key.pem`：商户私钥（极高敏感）
- `platform_cert.pem`：微信支付平台证书（可轮换）
- `pub_key.pem`：微信支付公钥模式下的公钥
