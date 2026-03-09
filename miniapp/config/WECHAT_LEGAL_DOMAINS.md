# WeChat Legal Domain Checklist (Step 4)

Current API domain:

- `https://oldphoto.sanjiangdai.com`

Add this domain in WeChat Mini Program admin:

1. `request` legal domain:
   - `https://oldphoto.sanjiangdai.com`
2. `uploadFile` legal domain:
   - `https://oldphoto.sanjiangdai.com`
3. `downloadFile` legal domain:
   - `https://oldphoto.sanjiangdai.com`

If OSS direct upload is enabled later, also add:

- `uploadFile`: `https://<your-bucket>.<ALIYUN_OSS_ENDPOINT>`
- `downloadFile`: `https://<ALIYUN_OSS_CDN_DOMAIN>` (or OSS domain)

Notes:

- Must be `https`, no IP, no localhost.
- Domain must have valid TLS certificate.
- Backend `PUBLIC_BASE_URL` should use the same domain (already required by this project).
