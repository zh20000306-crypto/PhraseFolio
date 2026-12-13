# NativeFlow 部署手册：Turso + Google Cloud Run（免费层）+ Cloudflare

代码已完成全套生产适配：
- **双模数据库**：本地/预览未配置 `TURSO_DATABASE_URL` 时自动使用本地 SQLite；线上配置 `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` 后自动切换为 Turso（libSQL over HTTPS，纯 JS 零原生二进制依赖）。
- **无状态会话**：用户会话（`user_sessions`）与管理员会话（`admin_sessions`）均持久化到数据库，兼容 Cloud Run 缩容到 0 及多实例扩容。
- **反代与健康检查**：已开启 `trust proxy`、优先识别 Cloudflare `CF-Connecting-IP`、提供 `/healthz` 探针、生产态 TTS 缓存自动写入 `/tmp`、静态资源配置 Cloudflare 友好缓存头。

---

## 第一步：创建 Turso 数据库并获取凭证

```bash
# 1. 安装并登录 Turso CLI
curl -sSfL https://get.tur.so/install.sh | bash
turso auth login

# 2. 创建数据库（推荐选离目标用户最近的区域，如 tokyo / sin / lax）
turso db create nativeflow --location sin

# 3. 获取数据库 URL 和 Token
turso db show nativeflow --url
turso db tokens create nativeflow
```

（可选）如需把当前本地 `data/nativeflow-telemetry.db` 中的已有账号、词卡、邀请码同步到 Turso：

```bash
TURSO_DATABASE_URL="libsql://你的数据库地址.turso.io" \
TURSO_AUTH_TOKEN="你的TursoToken" \
npx tsx scripts/migrate-to-turso.ts
```

---

## 第二步：部署到 Google Cloud Run 免费层

将项目导出到本地或推送到 GitHub 后，在项目根目录执行：

```bash
# 1. 登录并选定 GCP 项目
gcloud auth login
gcloud config set project YOUR_GCP_PROJECT_ID

# 2. 启用所需 API（仅首次需要）
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com

# 3. 一键构建并部署（符合免费层配额：512Mi / 1 vCPU / min-instances=0）
gcloud run deploy nativeflow \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 0 \
  --max-instances 3 \
  --concurrency 80 \
  --timeout 60 \
  --set-env-vars "NODE_ENV=production,APP_URL=https://你的域名" \
  --set-env-vars "GEMINI_API_KEY=你的GeminiKey,ADMIN_PASSCODE=你的后台强口令" \
  --set-env-vars "TURSO_DATABASE_URL=libsql://你的数据库地址.turso.io,TURSO_AUTH_TOKEN=你的TursoToken"
```

> 生产安全建议：敏感变量（`GEMINI_API_KEY`、`TURSO_AUTH_TOKEN`、`ADMIN_PASSCODE`）建议后续在 Cloud Run 控制台转为 **Secret Manager** 挂载，避免明文出现在命令行历史中。

部署完成后测试健康检查接口：

```bash
curl https://<你的CloudRun服务域名>/healthz
# 预期返回：{"ok":true,"db":"turso-http"}
```

---

## 第三步：接入 Cloudflare（自定义域名 + HTTPS + 边缘加速 + 防刷）

1. **绑定自定义域名**：
   - 在 Cloud Run 控制台 → **Manage Custom Domains** 添加你的域名（如 `app.yourdomain.com`），获取 Google 提供的 `CNAME` 目标（通常为 `ghs.googlehosted.com`）。
   - 在 Cloudflare DNS 中添加对应 `CNAME` 记录，先关闭小黄云（DNS Only）等 Google 完成 SSL 签发（约 5–15 分钟），签发完成后开启小黄云（Proxied）。
2. **SSL/TLS 设置**：
   - Cloudflare → **SSL/TLS** → 选择 **Full (strict)**，并开启 **Always Use HTTPS**。
3. **缓存规则（Cache Rules）**：
   - 规则 1：Path 以 `/api/` 或 `/healthz` 开头 → **Bypass Cache**（绝不缓存动态接口）。
   - 规则 2：Path 以 `/assets/` 开头 → **Eligible for Cache**（应用已自动下发 `max-age=31536000, immutable`）。
4. **基础防刷（Rate Limiting，免费层可用 1 条）**：
   - 针对 `POST /api/analyze-expression`、`POST /api/evaluate-sentence`、`POST /api/auth/*` 配置单 IP 频率限制（例如每 10 秒超过 20 次拦截），配合服务端自带的游客 3 次 / 用户每日 10 次额度与 `CF-Connecting-IP` 识别，双层保护 Gemini 账单安全。
