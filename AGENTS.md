# 开发约定（Agent 必读）

> 每次会话开始先读本文件，不要只靠对话记忆。新踩的坑、新约定随时追加。

## 项目定位与架构

- **Shelby Capsule**：面向新版 Shelby S3 Gateway（`https://s3.beta.shelby.xyz`，region `default`，path-style）的纯前端工具。
  把大量小文件在浏览器里打包成单个加密胶囊（`.sbcap`，AES-256-GCM + SHA-256 manifest），避开每对象 10 MiB 最小计费，
  并生成零知识分享链接（签名 URL 与密钥只放在 `#` 片段，不发给任何服务器）。
- **纯静态 Vite + React**，部署在 Vercel；**没有后端、没有数据库、不需要服务端环境变量**。
- 文件结构：
  - `src/views/` 三个页面：`Home.jsx`（连接 + Vault 列表/分享）、`Builder.jsx`（打包/封存/上传）、`Viewer.jsx`（收件人解密查看）。
  - `src/components/`：`AccountMenu.jsx`（可选 Google 登录 + Drive 备份）、`KeyGuide.jsx`（console 创建 key 引导 + 粘贴解析）、`SharePanel.jsx`、`Icons.jsx`。
  - `src/lib/`：`capsule.js`（容器/加密/计费）、`sha256.js`、`s3.js`（SigV4 S3 封装与报错文案）、`share.js`、`format.js`、
    `parseKey.js`（提取 `SHLB…` / `shelby_…` / bucket）、`storage.js`（浏览器持久化）、
    `google.js`（Google OAuth token + Drive appDataFolder）、`sync.js` + `syncMerge.js`（快照合并/同步）。
  - `tests/`：`capsule.test.mjs`、`parseKey.test.mjs`、`syncMerge.test.mjs`（Node 内置 test runner）。

## 硬性规则

- 思考过程必须用简体中文；回复默认简体中文，**界面文案一律英文**（面向国际评审/开发者）。
- 代码错误（含逻辑错误）、冗余和垃圾代码，发现了就当场清理；清理后必须跑单元测试、构建和（涉及 UI/交互时）端到端回归。
- 说「完成」前必须真实运行验证；每次测试/构建都把完整输出（stdout+stderr）保存到
  `E:\WorkBuddy\.workbuddy\scratch\shelby-upload-tool\build.log`（或 `test.log`）。
- 临时文件（脚本、截图、日志、E2E）一律放 `E:\WorkBuddy\.workbuddy\scratch\shelby-upload-tool\`，不要放进仓库。
- 不主动启动本地服务器/预览；交付物是静态源码，必要时用无头 Edge/Chromium 截图确认。
- git 提交 / 推送 / 发布前先问用户；除非用户明确要求，否则不要自行推送。
- 版本号改动必须全量同步：`package.json`、`README.md`（如有提及）、git tag/Release 资产名。
- 改功能后同步更新 `README.md`；不要无故新增依赖（当前仅 `react`、`react-dom`、AWS S3 SDK + presigner、Vite）。
- **绝不把真实 Access Key / Secret / Google Client Secret 写进代码或测试**；测试用假值（如 `SHLBtestdemo…`）。

## 构建与验证

```bash
cd F:/shelby-upload-tool
npm test                 # node --test tests/capsule.test.mjs tests/parseKey.test.mjs tests/syncMerge.test.mjs tests/google.test.mjs
npm run build            # vite build -> dist/（Vercel outputDirectory）
```

- 构建产物在 `dist/`，已被 `.gitignore` 忽略，不要提交。
- 端到端脚本在 `E:\WorkBuddy\.workbuddy\scratch\shelby-upload-tool\pw\`：`e2e.mjs`（基础胶囊）、
  `e2e2.mjs`（passphrase 胶囊与错误提示）、`sync-flow.mjs`（Google 登录/Drive 同步 mock 流程）。
  用 `playwright-core` 驱动本机 Edge 无头，通过 `http://localhost:5199` 路由拦截加载 `dist/index.html` 并 mock OAuth/Drive，
  上传走真实 S3（`my-first-shelby-bucket`，测试后删除对象）。改动交互/路由后三套都要回归，0 console error。

## 关键约束与踩坑

- **计费模型**：Shelby 对每个对象（及每个 multipart 分片）按 **10 MiB 向上取整**计费；Free 档 10 GiB 存储 + 10 GiB egress/月。
  所有计费展示用 `billedBytes` / `billingSummary`（`BILLING_UNIT = 10 MiB`）。
- **S3 网关约束（实测）**：
  - 浏览器可直连（SigV4 场景 CORS 已放开），但 **不支持预签名 PUT（405）**，上传只能在浏览器里用 AWS SDK 签名直传；
  - 对象 **永不过期、不可修改、无版本控制、无 CopyObject（501）、无生命周期**；`DeleteObjects`（批量删除）不可用，用单对象删除；
  - 网关会拒绝 flexible checksum 的 `aws-chunked`，S3Client 必须设 `requestChecksumCalculation: 'WHEN_REQUIRED'` 与 `responseChecksumValidation: 'WHEN_REQUIRED'`；
  - 单对象 ≤ 5 GiB；multipart 分片必须 ≥ 5 MiB 且建议 ≥ 10 MiB（项目用 `PART_SIZE = 10 MiB`，>20 MiB 才分片，最多 10000 片）。
- **分享链接**：`<origin>/#/c?u=<presigned GET url>&k=<base64url 256-bit key>`；`#` 后内容不进服务器，Viewer 直接在浏览器解密并校验 SHA-256。
  口令模式链接只带 `u`（不带 `k`），是否需要口令由胶囊 header 的 `mode` 判断（不再使用 `p=1` 标记）。
- **Key 安全**：Access Key ID 以 `SHLB` 开头，Secret 以 `shelby_` 开头且只在 console 创建时展示一次；
  `parseKey.js` 支持控制台文案、`.env`、rclone、JSON、boto3 片段，会忽略 `<your-api-key>` 之类占位符。
- **Google 登录（默认启用）**：`src/lib/google.js` 内置公开 OAuth Web Client ID（仅标识、可公开，绑定 `https://shelby-beta.vercel.app`），
  `VITE_GOOGLE_CLIENT_ID` 可覆盖；纯前端 GIS token client，Account 面板直接显示 **Continue with Google**。
  仅当移除内置常量（且无 env）时才回退为“粘贴 Client ID”的自取表单。**Client Secret 永不写入代码/文档/测试**，GIS token flow 也不需要它；
  作用域 `openid email profile drive.appdata`，同步文件 `shelby-capsule-sync.json` 存在用户自己的 Drive `appDataFolder`；
  Drive 备份开关默认关闭，只有手动打开后才会上传；登录 token 存 `sessionStorage`（约 1 小时过期）。
  **登录/OAuth 与 Shelby console 的 key 创建是两套体系**：应用内无法调 Shelby 私有接口创建 key，只能引导用户去 console 创建后粘贴回来。
- **本地存储**：`sessionStorage` 默认存当前连接（勾选 Remember 后写 `localStorage`）；保存的连接列表、胶囊密钥库（仅 link-key 模式，不存 passphrase）
  在 `localStorage`；`storage.js` 通过 `subscribeStorage('connection'|'vault'|'google'|'sync')` 通知界面刷新。
- **同步合并**：`syncMerge.js` 为纯函数（可单测），连接按 `endpoint|region|bucket|accessKeyId` 去重、vault 按对象 key 取 `savedAt` 较新者；
  `pullAndMerge` 拉取→合并→若远端无变化则不写回→回填本地。
- `capsule.js` 容器格式：40 字节 header（`SBCAP1` + flags + mode + 16B salt + 8B nonce prefix + 4B PBKDF2 iterations + 4B reserved），
  加密负载按 4 MiB 分块 AES-GCM（nonce = prefix(8)‖chunkIndex(4)，AAD = `SBCAP1:<index>`）；改格式必须兼容旧胶囊或升级版本号并同步测试。
