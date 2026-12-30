export interface Env {
  /** D1 数据库绑定:群聊长期记忆 */
  DB: D1Database;

  /** QQ 开放平台 AppID */
  QQ_APP_ID: string;
  /** QQ 开放平台 BotSecret,同时用于 Ed25519 验签 */
  QQ_BOT_SECRET: string;

  /** DeepSeek key,配置后作为首选供应商 */
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  /** 仅供本地联调/测试覆盖,生产不配置 */
  DEEPSEEK_BASE_URL?: string;

  /** 智谱开放平台 key,作为兜底供应商 */
  GLM_API_KEY?: string;
  /** 逗号分隔的模型链,按顺序故障转移;不配置则用默认免费档链 */
  GLM_MODELS?: string;
  /** 仅供本地联调/测试覆盖,生产不配置 */
  GLM_BASE_URL?: string;

  /** 仅供本地联调/测试覆盖,生产不配置 */
  QQ_API_BASE?: string;

  /** 人格提示词,整体覆盖 src/prompt/persona.txt */
  BOT_PROMPT?: string;
  /** 逗号分隔的机器人昵称,群里提到就必接话;默认见 state.ts 的 DEFAULT_ALIASES */
  BOT_ALIASES?: string;
  /** 随机插话概率(0-1),默认 "0.3" */
  CHIME_RATE?: string;

  /** 随机图 / 随机视频接口:多条用分号或换行分隔,每条 [image|video|any]|<url> */
  MEDIA_APIS?: string;

  /** 逗号分隔的管理员 member_openid:允许清空记忆、重做画像等高权限动作 */
  ADMIN_OPENIDS?: string;

  /** 成员每 N 条发言做一次画像,默认 20 */
  PORTRAIT_EVERY?: string;
  /** 成员累计发言达到该条数后停止自动画像,默认 100 */
  PORTRAIT_MAX?: string;
  /** 群消息每 N 条更新一次群风格,默认 150 */
  STYLE_EVERY?: string;
  /** 生成成员画像所需最少发言条数,默认 5 */
  PORTRAIT_MIN_SAMPLES?: string;
  /** 生成群风格所需最少样本条数,默认 10 */
  STYLE_MIN_SAMPLES?: string;

  /** 静默多少分钟后可安排主动发言,默认 30 */
  IDLE_AFTER_MIN?: string;
  /** 静默后随机等待上限(分钟),默认 300 */
  IDLE_MAX_WAIT_MIN?: string;
  /** 群消息总量低于该值不主动发言,默认 10 */
  IDLE_MIN_MSGS?: string;
  /** 单次 cron 最多处理几个群,默认 3 */
  IDLE_BATCH?: string;

  /** 语义检索用的 embedding key,不配则回落到 GLM_API_KEY */
  EMBEDDING_API_KEY?: string;
  /** 默认 https://open.bigmodel.cn/api/paas/v4 */
  EMBEDDING_BASE_URL?: string;
  /** 默认 embedding-3 */
  EMBEDDING_MODEL?: string;
  /** 关键词命中少于此值时补向量检索,默认 2 */
  SEMANTIC_MIN_HITS?: string;
  /** 语义检索返回条数,默认 3 */
  SEMANTIC_TOP_K?: string;
}

export type TextPart = { type: "text"; text: string };
export type ImagePart = {
  type: "image_url";
  image_url: { url: string; detail: "low" | "high" | "original" | "auto" };
};
export type ContentPart = TextPart | ImagePart;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  /** 历史消息恒为 string;仅当前这条 user 消息可能带图片 parts */
  content: string | ContentPart[];
}
