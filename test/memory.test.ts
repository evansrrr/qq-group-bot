import { describe, expect, it } from "vitest";
import {
  COMPACT_AFTER,
  RECALL_LIMIT,
  escapeLike,
  extractKeywords,
  formatGap,
  formatHistoryForContext,
  formatMemberStats,
  formatMessageClock,
  formatRecallHits,
  formatRecallReply,
  stripTimePrefix,
  formatSummaryBlock,
  scoreHits,
  selectRecentForContext,
  shouldCompact,
  type MemoryHit,
  type MemberRow,
} from "../src/memory/query";

const hit = (id: number, content: string, author = "张三"): MemoryHit => ({
  id,
  role: "user",
  author,
  content,
  createdAt: new Date("2026-10-28T13:03:00Z").getTime(),
});

describe("extractKeywords", () => {
  it("短词整体保留", () => {
    expect(extractKeywords("日本旅游")).toEqual(["日本旅游"]);
  });

  it("长句切二元组且过滤纯虚词组合", () => {
    const kws = extractKeywords("上次说的那个日本旅游攻略还记得吗");
    expect(kws).toContain("日本");
    expect(kws).toContain("旅游");
    expect(kws).not.toContain("那个");
    expect(kws).not.toContain("的吗");
  });

  it("去掉 @标记 / URL / 方括号占位", () => {
    const kws = extractKeywords("<@ABC123> 看这个 https://a.com/x [附带1张图片] 猫猫");
    expect(kws.join(",")).not.toContain("http");
    expect(kws.join(",")).not.toContain("附带");
    expect(kws).toContain("猫猫");
  });

  it("英文数字保留并转小写", () => {
    expect(extractKeywords("DeepSeek V3 好用")).toContain("deepseek");
  });

  it("去重且受上限约束", () => {
    const kws = extractKeywords("日本旅游日本旅游日本旅游日本旅游", 3);
    expect(kws.length).toBeLessThanOrEqual(3);
    expect(new Set(kws).size).toBe(kws.length);
  });

  it("纯虚词句子抽不出关键词", () => {
    expect(extractKeywords("在吗")).toEqual([]);
  });
});

describe("scoreHits", () => {
  it("多关键词命中越多排越前", () => {
    const rows = [hit(1, "今天天气不错"), hit(2, "日本旅游攻略"), hit(3, "日本旅游很好玩攻略也全")];
    const ranked = scoreHits(rows, ["日本", "旅游", "攻略"]);
    expect(ranked[0].id).toBe(3);
    expect(ranked.map((r) => r.id)).not.toContain(1);
  });

  it("单个关键词最多计 3 次,刷屏长文本压不过同样命中的新消息", () => {
    const spam = hit(9, "日本".repeat(50));
    const normal = hit(10, "日本旅游,日本料理,日本动漫,日本音乐");
    // 不封顶时 spam 得 50 分必赢;封顶后两者都是 3 分,按 id 新的优先
    const ranked = scoreHits([spam, normal], ["日本"]);
    expect(ranked[0].id).toBe(10);
  });

  it("无命中返回空", () => {
    expect(scoreHits([hit(1, "今天吃什么")], ["日本"])).toEqual([]);
  });

  it("minScore 卡掉只沾一个常见词的噪声", () => {
    const rows = [hit(1, "今天买了新猫"), hit(2, "猫猫可爱,猫猫想摸,猫猫好乖")];
    expect(scoreHits(rows, ["猫"], 2).map((r) => r.id)).toEqual([2]);
  });
});

describe("formatMessageClock", () => {
  const now = new Date("2026-12-31T08:00:00Z").getTime(); // 北京 12-31 16:00

  it("当天只显示 HH:MM", () => {
    expect(formatMessageClock(new Date("2026-12-31T06:05:00Z").getTime(), now)).toBe("14:05");
  });

  it("昨天带「昨天」", () => {
    expect(formatMessageClock(new Date("2026-12-30T13:30:00Z").getTime(), now)).toBe("昨天 21:30");
  });

  it("更早带日期", () => {
    expect(formatMessageClock(new Date("2026-12-28T01:00:00Z").getTime(), now)).toBe("12-28 09:00");
  });
});

describe("formatGap", () => {
  it("按分钟/小时/天输出", () => {
    expect(formatGap(5 * 60_000)).toBe("5 分钟");
    expect(formatGap(2 * 3_600_000)).toBe("2 小时");
    expect(formatGap(90 * 60_000)).toBe("1 小时 30 分钟");
    expect(formatGap(26 * 3_600_000)).toBe("1 天 2 小时");
  });
});

describe("selectRecentForContext", () => {
  const now = 1_800_000_000_000;
  const row = (id: number, agoMs: number) => ({ id, createdAt: now - agoMs });

  it("最近 30 分钟内的都保留", () => {
    const rows = [row(1, 25 * 60_000), row(2, 10 * 60_000), row(3, 60_000)];
    expect(selectRecentForContext(rows, now, 20).map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("窗口外且超过保底条数时丢掉旧消息", () => {
    const rows = Array.from({ length: 15 }, (_, i) => row(i + 1, (15 - i) * 3_600_000));
    const picked = selectRecentForContext(rows, now, 20);
    expect(picked.map((r) => r.id)).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it("窗口外也至少保留最近 8 条(不足 8 条就全留)", () => {
    const rows = Array.from({ length: 5 }, (_, i) => row(i + 1, (5 - i) * 3_600_000));
    expect(selectRecentForContext(rows, now, 20).map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("不超过 limit,空数组返回空", () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(i + 1, 1000));
    expect(selectRecentForContext(rows, now, 20)).toHaveLength(20);
    expect(selectRecentForContext([], now, 20)).toEqual([]);
  });
});

describe("formatHistoryForContext", () => {
  const now = new Date("2026-12-31T08:00:00Z").getTime();

  it("带时间标签、发言人和角色", () => {
    const rows: MemoryHit[] = [
      {
        id: 1,
        role: "user",
        author: "张三",
        content: "在吗",
        createdAt: new Date("2026-12-31T07:50:00Z").getTime(),
      },
      {
        id: 2,
        role: "assistant",
        author: null,
        content: "干嘛",
        createdAt: new Date("2026-12-31T07:51:00Z").getTime(),
      },
    ];
    expect(formatHistoryForContext(rows, now)).toEqual([
      { role: "user", content: "[15:50] 张三: 在吗" },
      // 自己的回复不带时间前缀,否则模型下一轮会模仿着带上
      { role: "assistant", content: "干嘛" },
    ]);
  });

  it("间隔超过 30 分钟标出断档", () => {
    const rows: MemoryHit[] = [
      {
        id: 1,
        role: "user",
        author: "张三",
        content: "早",
        createdAt: new Date("2026-12-31T01:00:00Z").getTime(),
      },
      {
        id: 2,
        role: "user",
        author: "李四",
        content: "晚",
        createdAt: new Date("2026-12-31T05:30:00Z").getTime(),
      },
    ];
    const out = formatHistoryForContext(rows, now);
    expect(out[1].content).toBe("（距上一条隔了 4 小时 30 分钟）[13:30] 李四: 晚");
  });
});

describe("stripTimePrefix", () => {
  it("剥掉开头的时间标签", () => {
    expect(stripTimePrefix("[16:32] 哈哈")).toBe("哈哈");
    expect(stripTimePrefix("  [昨天 21:05] 在的在的")).toBe("在的在的");
    expect(stripTimePrefix("[12-30 09:00] 你昨天说过")).toBe("你昨天说过");
    expect(stripTimePrefix("（距上一条隔了 4 小时 30 分钟）[13:30] 早")).toBe("早");
    expect(stripTimePrefix("（距上一条隔了 2 分钟）[13:30] 嗯")).toBe("嗯");
  });

  it("不误伤正文里的时间与正常内容", () => {
    expect(stripTimePrefix("12:30 开会对吧")).toBe("12:30 开会对吧");
    expect(stripTimePrefix("哈哈,今天摸鱼")).toBe("哈哈,今天摸鱼");
    expect(stripTimePrefix("[笑] 这也行")).toBe("[笑] 这也行");
    expect(stripTimePrefix("")).toBe("");
  });
});

describe("formatRecallHits", () => {
  it("无命中返回 null", () => {
    expect(formatRecallHits([])).toBeNull();
  });

  it("带日期、作者与条数上限", () => {
    const hits = Array.from({ length: 8 }, (_, i) => hit(i + 1, `第${i + 1}条聊天`));
    const block = formatRecallHits(hits) ?? "";
    expect(block).toContain("群聊历史片段");
    expect(block).toContain("张三");
    expect(block).toContain("10/28");
    expect(block.split("\n").length).toBe(RECALL_LIMIT + 1);
  });

  it("超长内容截断", () => {
    const block = formatRecallHits([hit(1, "字".repeat(300))]) ?? "";
    expect(block).toContain("…");
    expect(block.length).toBeLessThan(200);
  });
});

describe("formatSummaryBlock", () => {
  it("无摘要返回 null,有摘要带包裹", () => {
    expect(formatSummaryBlock(null)).toBeNull();
    expect(formatSummaryBlock("群里常聊游戏")).toContain("群聊长期记忆摘要");
    expect(formatSummaryBlock("群里常聊游戏")).toContain("群里常聊游戏");
  });
});

describe("shouldCompact", () => {
  it("达到阈值才压缩", () => {
    expect(shouldCompact(COMPACT_AFTER - 1)).toBe(false);
    expect(shouldCompact(COMPACT_AFTER)).toBe(true);
  });
});

describe("formatMemberStats", () => {
  const row: MemberRow = {
    name: "张三",
    msg_count: 10,
    char_count: 80,
    first_seen: new Date("2026-10-20T02:00:00Z").getTime(),
    last_seen: new Date("2026-10-29T14:10:00Z").getTime(),
    last_msg: "今天摸鱼",
  };

  it("没记录时给提示", () => {
    expect(formatMemberStats(null)).toContain("还没记到这个人");
  });

  it("展示条数、平均字数与最近一句", () => {
    const text = formatMemberStats(row);
    expect(text).toContain("说过 10 句");
    expect(text).toContain("平均 8 字");
    expect(text).toContain("最近一句: 今天摸鱼");
  });
});

describe("formatRecallReply", () => {
  it("无命中给出提示文案", () => {
    expect(formatRecallReply([])).toContain("没翻到");
  });

  it("有命中带序号与作者", () => {
    const text = formatRecallReply([hit(1, "今天摸鱼好开心", "群友甲")]);
    expect(text).toContain("翻到 1 条");
    expect(text).toContain("群友甲: 今天摸鱼好开心");
  });
});

describe("escapeLike", () => {
  it("转义 LIKE 通配符,防 % 全表匹配", () => {
    expect(escapeLike("100%")).toBe("100\\%");
    expect(escapeLike("a_b")).toBe("a\\_b");
    expect(escapeLike("c\\d")).toBe("c\\\\d");
  });
});
