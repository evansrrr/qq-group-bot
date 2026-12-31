/**
 * 记忆层的纯函数:关键词提取、命中打分、上下文格式化。
 * 不依赖 D1 / 网络,便于单测。
 */

export const RECENT_LIMIT = 20;
/** 未摘要消息达到该条数触发一次滚动摘要 */
export const COMPACT_AFTER = 40;
export const SUMMARY_MAX_CHARS = 400;
export const RECALL_LIMIT = 5;
/** 自动注入聊天的召回片段上限:比 /recall 少,避免旧话带偏当前话题 */
export const CONTEXT_RECALL_LIMIT = 3;
/** 上下文里的旁听消息只看最近这段时间,避免把几天前的话当成"刚刚在聊" */
export const RECENT_WINDOW_MS = 30 * 60 * 1000;
/** 不管隔了多久,至少保留最近这几条旁听消息 */
export const RECENT_MIN_KEEP = 8;
/** 相邻消息间隔超过该值,在上下文里标出"隔了多久" */
export const GAP_MS = 30 * 60 * 1000;
/** 关键词召回在 SQL 侧最多扫多少条,避免大群全表扫 */
export const RECALL_SCAN_LIMIT = 200;
/** 每群最多保留的原始消息条数,超出删最旧(信息已进摘要) */
export const MAX_STORED_MESSAGES = 500;
export const SEEN_TTL_MS = 10 * 60 * 1000;

export interface MemoryHit {
  id: number;
  role: string;
  author: string | null;
  content: string;
  createdAt: number;
}

export interface MemberRow {
  name: string;
  msg_count: number;
  char_count: number;
  first_seen: number;
  last_seen: number;
  last_msg: string | null;
}

/** 高频虚词:由它们组成的二元组做搜索词没有区分度 */
const STOP_CHARS = new Set(
  "的了是我你他她它吗呢吧啊呀哦嗯在有这那就都也还么什怎为和与及但或如果因所以个一上下来去说讲要会能可对给把被让很太更最又已再才只没过着得嘛呗咯喔诶".split(
    "",
  ),
);

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function isStopword(word: string): boolean {
  return [...word].every((ch) => STOP_CHARS.has(ch));
}

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * 从一句话里抽 SQL 可用的检索词。
 * 中文没有分词器,退化为:短词整体保留,长句切二元组(过滤纯虚词二元组)。
 * 噪声词只是匹配不到,不会影响打分排序,成本远低于引一个分词库。
 */
export function extractKeywords(text: string, max = 10): string[] {
  const cleaned = text
    .replace(/<@[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[[^\]]*\]/g, " ");
  const tokens = cleaned.split(/[^\p{Script=Han}A-Za-z0-9]+/u).filter(Boolean);

  const out: string[] = [];
  const seen = new Set<string>();
  const push = (word: string): void => {
    const key = word.toLowerCase();
    if (key.length < 2 || seen.has(key) || isStopword(key)) return;
    seen.add(key);
    out.push(key);
  };

  for (const token of tokens) {
    if (out.length >= max) break;
    if (/^[A-Za-z0-9]+$/.test(token) || token.length <= 4) {
      push(token);
      continue;
    }
    for (let i = 0; i < token.length - 1 && out.length < max; i++) {
      push(token.slice(i, i + 2));
    }
  }
  return out.slice(0, max);
}

/** 按命中关键词个数打分(单关键词最多计 3 次,防刷屏长文本霸榜);minScore 用来卡掉只沾一个常见词的噪声结果 */
export function scoreHits(hits: MemoryHit[], keywords: string[], minScore = 1): MemoryHit[] {
  const scored = hits.map((hit) => {
    const content = hit.content.toLowerCase();
    let score = 0;
    for (const kw of keywords) {
      let from = 0;
      let times = 0;
      while (times < 3) {
        const at = content.indexOf(kw, from);
        if (at < 0) break;
        times++;
        from = at + kw.length;
      }
      score += times;
    }
    return { hit, score };
  });
  return scored
    .filter((s) => s.score >= minScore)
    .sort((a, b) => b.score - a.score || b.hit.id - a.hit.id)
    .map((s) => s.hit);
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function beijingClock(ts: number): { day: number; date: string; clock: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ts));
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const hh = get("hour").padStart(2, "0");
  const mm = get("minute").padStart(2, "0");
  return {
    day: Date.UTC(year, month - 1, day),
    date: `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} ${hh}:${mm}`,
    clock: `${hh}:${mm}`,
  };
}

/** 消息时间标签:当天只写 HH:MM,昨天写"昨天 HH:MM",更早写 MM-DD HH:MM */
export function formatMessageClock(ts: number, now: number): string {
  const t = beijingClock(ts);
  const n = beijingClock(now);
  const diffDays = Math.round((n.day - t.day) / 86_400_000);
  if (diffDays === 0) return t.clock;
  if (diffDays === 1) return `昨天 ${t.clock}`;
  return t.date;
}

/** 把一段时长说成"X 分钟 / X 小时 Y 分钟 / X 天 Y 小时" */
export function formatGap(ms: number): string {
  const totalMin = Math.max(1, Math.floor(ms / 60_000));
  if (totalMin < 60) return `${totalMin} 分钟`;
  const hours = Math.floor(totalMin / 60);
  if (hours < 24) {
    const rest = totalMin % 60;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days} 天 ${restHours} 小时` : `${days} 天`;
}

/**
 * 挑出要放进上下文的旁听消息:最近 RECENT_WINDOW_MS 内的全留,
 * 但至少保底最近 RECENT_MIN_KEEP 条,最多 limit 条。避免把几天前的旧话当"刚刚在聊"。
 */
export function selectRecentForContext<T extends { createdAt: number }>(
  rows: T[],
  now: number,
  limit = RECENT_LIMIT,
): T[] {
  if (rows.length === 0) return [];
  const tail = rows.slice(-limit);
  const cutoff = now - RECENT_WINDOW_MS;
  const inWindow = tail.filter((r) => r.createdAt >= cutoff).length;
  const keep = Math.min(tail.length, Math.max(inWindow, RECENT_MIN_KEEP));
  return tail.slice(tail.length - keep);
}

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * 把最近消息格式化成带时间标签的对话历史。
 * 相邻两条间隔超过 GAP_MS 时在内容开头标出断档,让模型知道对话不是连续的。
 */
export function formatHistoryForContext(rows: MemoryHit[], now: number): HistoryMessage[] {
  const out: HistoryMessage[] = [];
  let prev: number | null = null;
  for (const row of rows) {
    let prefix = `[${formatMessageClock(row.createdAt, now)}]`;
    if (prev !== null && row.createdAt - prev >= GAP_MS) {
      prefix = `（距上一条隔了 ${formatGap(row.createdAt - prev)}）${prefix}`;
    }
    prev = row.createdAt;
    if (row.role === "assistant") {
      // 自己的历史回复不带时间/名字前缀:带了模型会照样模仿,把标签写进新回复里
      out.push({ role: "assistant", content: row.content });
    } else {
      out.push({ role: "user", content: `${prefix} ${row.author ?? "某人"}: ${row.content}` });
    }
  }
  return out;
}

/**
 * 剥掉模型模仿聊天格式带出的开头时间标签:`[16:32]`、`[昨天 21:05]`、`[12-30 09:00]`,
 * 以及断档提示 `（距上一条隔了 4 小时）`。只在带括号时剥,避免误伤「12:30 开会」这类正文。
 */
export function stripTimePrefix(text: string): string {
  const gap = /^\s*[（(]\s*距上一条隔了[^）)]{0,40}[）)]\s*/;
  const clock =
    /^\s*[\[【]\s*(?:(?:昨天|今天|前天)\s*)?(?:\d{4}[-/])?\d{1,2}(?:[-/]\d{1,2})?\s*\d{1,2}:\d{2}\s*[\]】]\s*/;
  let out = text;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(gap, "").replace(clock, "");
    if (next === out) break;
    out = next;
  }
  return out;
}

export function formatRecallHits(hits: MemoryHit[], limit = RECALL_LIMIT): string | null {
  const top = hits.slice(0, limit);
  if (top.length === 0) return null;
  const lines = top.map((h, i) => {
    const who = h.author ?? "机器人";
    return `${i + 1}. ${formatTime(h.createdAt)} ${who}: ${clip(h.content, 120)}`;
  });
  return [
    "【群聊历史片段 | 仅参考:只在与当前消息明确相关时用,不相关就忽略;别复述,别说你在查记录】",
    ...lines,
  ].join("\n");
}

export function formatSummaryBlock(summary: string | null): string | null {
  if (!summary) return null;
  return `【群聊长期记忆摘要 | 供你理解群内人和事,不要直接复述】\n${summary}`;
}

export function shouldCompact(pending: number): boolean {
  return pending >= COMPACT_AFTER;
}

export function formatMemberStats(row: MemberRow | null): string {
  if (!row) return "还没记到这个人,多聊两句吧~";
  const avg = row.msg_count > 0 ? Math.round(row.char_count / row.msg_count) : 0;
  const lines = [
    `${row.name}: 说过 ${row.msg_count} 句,平均 ${avg} 字`,
    `首次 ${formatTime(row.first_seen)} / 最近 ${formatTime(row.last_seen)}`,
  ];
  if (row.last_msg) lines.push(`最近一句: ${clip(row.last_msg, 80)}`);
  return lines.join("\n");
}

export function formatRecallReply(hits: MemoryHit[]): string {
  if (hits.length === 0) return "没翻到相关的聊天记录~";
  const lines = hits
    .slice(0, RECALL_LIMIT)
    .map((h, i) => `${i + 1}. ${formatTime(h.createdAt)} ${h.author ?? "机器人"}: ${clip(h.content, 80)}`);
  return [`翻到 ${hits.length} 条:`, ...lines].join("\n");
}
