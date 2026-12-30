# qq-group-bot

使用 Cloudflare Workers 上的 QQ 群机器人。@ 它就回话，开了「接收所有消息」也会偶尔自己接话。聊天记录保存使用 D1 数据库

模型先走 DeepSeek，失败自动降到智谱 GLM 免费档；支持图片、引用消息、联网搜索。

英文说明 [README_EN.md](./README_EN.md)。

## 本地运行

```bash
git clone https://github.com/evansrrr/qq-group-bot.git
cd qq-group-bot
npm install
cp .dev.vars.example .dev.vars   # 填 AppID、BotSecret、至少一个模型 key
npm run db:create                # 把输出的 database_id 填进 wrangler.jsonc
npm run db:migrate:local         # 可跳过
npm run dev
```

`curl http://127.0.0.1:8787/health` 返回 `ok`。`wrangler.jsonc` 里的 `database_id` 是占位值，上线前必须换成自己的

## 配置

必填 `QQ_APP_ID`、`QQ_BOT_SECRET`；`DEEPSEEK_API_KEY` 和 `GLM_API_KEY` 二选一。线上用 `npx wrangler secret put <名字>`

| 变量 | 用途 |
| --- | --- |
| `BOT_PROMPT` | 覆盖默认人格提示词 |
| `BOT_ALIASES` | 逗号分隔的昵称，被提到必接话，默认 `小鲸,鲸鱼,机器人` |
| `CHIME_RATE` | 随机插话概率，默认 0.3；为 0 只在被 @ 时发言 |
| `ADMIN_OPENIDS` | 管理员 `member_openid` |
| `PORTRAIT_EVERY` / `STYLE_EVERY` | 画像 / 群风格更新频率，默认 20 / 150 条 |
| `IDLE_AFTER_MIN` / `IDLE_MAX_WAIT_MIN` | 冷场后发言、随机等待上限，默认 30 / 300 分钟 |
| `EMBEDDING_API_KEY` | 语义检索，fallback纯关键词 |
| `MEDIA_APIS` | 随机图 / 视频接口，见下 |

其余变量和默认值都在 `.dev.vars.example`。D1 不是环境变量，是 `wrangler.jsonc` 里的 `DB` 绑定。

## 记忆

D1 按群隔离。每群留最近 500 条原文，攒够 40 条没摘要的就在后台压一次 400 字摘要，另外记成员统计和消息去重。回复前取最近 20 条 + 摘要 + 检索命中的旧话；检索先用 SQL `LIKE`，命中不到 2 条才调 embedding 补语义。摘要、画像、群风格、向量化全放 `waitUntil`，不挡回话。

成员每 20 条发言画一次像，满 100 条停；群消息每 150 条更新一次说话风格。静默 30 分钟后，cron 在之后 0~5 小时里挑个时间点主动说一句，发过就不再排，等有人重新说话。cron 每分钟跑一次，不需要就把 `wrangler.jsonc` 的 `triggers` 删掉。

图片只在当次请求里转 base64 发给视觉模型

## 随机图 / 视频

配了 `MEDIA_APIS` 后，@ 它说「来张图」「来个视频」「随机来个视频」，就从配置的接口取一个媒体发到群里。多个源之间随机挑。

```
MEDIA_APIS=image|https://example.com/api/random-image;video|https://example.com/api/random-video
```

多条用分号或换行分隔，每条 `[image|video|any]|<url>`（可以不写类型）。接口支持三种形式：直接返回文件、302 跳到文件、返回带媒体地址的 JSON（自动取最像媒体的那个 URL）。

QQ 群只收 png/jpg 图片和 mp4 视频，gif/webp 等其他格式会被拒绝。3MB 以内的文件由 Worker 下载后 base64 直传；更大的不下载，把最终 URL 交给 QQ 平台自己拉（所以接口地址要公网可达）。

## 部署

```bash
npx wrangler login
npm run db:migrate
npx wrangler secret put QQ_APP_ID
npx wrangler secret put QQ_BOT_SECRET
npx wrangler secret put DEEPSEEK_API_KEY
npm run deploy
```

首次部署先 `npm run db:create` 换掉占位的 `database_id`，再跑 `db:migrate`。默认地址是 `https://<worker-name>.<subdomain>.workers.dev`，回调填 `https://<你的域名>/qq/webhook`，平台只放行 80/443/8080/8443 端口。要绑自定义域名，把 `wrangler.jsonc` 里注释掉的 `routes` 打开改成自己的。

到 [q.qq.com](https://q.qq.com/) 创建机器人，消息接收选 Webhook，填回调地址，订阅 `GROUP_AT_MESSAGE_CREATE`。如果需要插话，再打开「接收所有消息」并订阅 `GROUP_MESSAGE_CREATE`。

## 改人格

直接改 `src/prompt/persona.txt`，或用 `BOT_PROMPT` 整个覆盖。允许用单独一行 `---` 分隔，它就会拆成多条发

## 测试

```bash
npm run typecheck
npm test
npm run smoke
```

`smoke` 会起本地 Worker、mock 掉上游跑完整链路，不产生真实 API 费用；需要 8787 和 9099 端口空闲，跑完会还原 `.dev.vars`。

## 注意

- 冷场主动消息要 QQ 开放平台的主动消息额度
- 被动回复每条消息 5 分钟内最多 5 次，长回复会按 500 字切成最多 4 条
- 图片下载到 Worker 内存转 base64，注意内存和 CPU 时间上限
- 随机图 / 视频来自你配置的第三方接口，它的可用性和内容由你负责；发不出去时会回一句提示，不影响其他功能
- 只处理群消息，私聊、语音、视频不支持

代码入口 `src/index.ts`（验签、分发、发送），记忆相关都在 `src/memory/`，模型降级链在 `src/llm.ts`

MIT LICENSE
