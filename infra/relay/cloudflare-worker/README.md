# Cloudflare Worker AI Relay

This Worker relays image restoration calls to Google GenAI from an overseas edge location.
Your WeChat miniapp still talks only to your main backend.

## 1) Prerequisites

- Cloudflare account
- `wrangler` CLI

```bash
npm install -g wrangler
```

## 2) Configure Worker

```bash
cd infra/relay/cloudflare-worker
cp wrangler.toml.example wrangler.toml
wrangler login
```

Set secrets (do not commit them):

```bash
wrangler secret put GOOGLE_GENAI_API_KEY
wrangler secret put RELAY_SECRET
```

Optional variable in `wrangler.toml`:

- `GOOGLE_GENAI_MODEL` (default `gemini-3-pro-image-preview`)

## 3) Deploy

```bash
wrangler deploy
```

For non-interactive environments, set API token first:

```bash
export CLOUDFLARE_API_TOKEN=your_token
wrangler deploy
```

PowerShell:

```powershell
$env:CLOUDFLARE_API_TOKEN = "your_token"
wrangler deploy
```

You will get a URL like:

`https://old-photo-ai-relay.<your-subdomain>.workers.dev/v1/restore`

## 4) Connect Backend

Set in backend env:

```env
AI_RELAY_ENDPOINT=https://old-photo-ai-relay.<your-subdomain>.workers.dev/v1/restore
AI_RELAY_SECRET=the same value used in wrangler secret put RELAY_SECRET
AI_RELAY_TIMEOUT_MS=120000
```

Notes:

- When `AI_RELAY_ENDPOINT` is set, backend uses Relay first.
- You can keep `GOOGLE_GENAI_API_KEY` only in Relay.
- Backend still stores final images in your own storage (local/OSS/R2).

## 5) Health Check

```bash
curl https://old-photo-ai-relay.<your-subdomain>.workers.dev/health
```

Expected response:

```json
{"ok":true}
```
