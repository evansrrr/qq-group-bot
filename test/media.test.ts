import { describe, expect, it } from "vitest";
import {
  extOf,
  extractMediaUrl,
  fileTypeOf,
  mediaKindOf,
  parseMediaSources,
  pickCandidates,
  resolveMedia,
  sniffFormat,
  toBase64,
  type FetchLike,
} from "../src/media";

const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const GIF_HEAD = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const WEBP_HEAD = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
]);
const MP4_HEAD = new Uint8Array([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32,
]);
const HTML = new TextEncoder().encode("<!doctype html><html></html>");

describe("parseMediaSources", () => {
  it("空配置返回空数组", () => {
    expect(parseMediaSources(undefined)).toEqual([]);
    expect(parseMediaSources("  ")).toEqual([]);
  });

  it("解析带类型的多条(分号/换行分隔)", () => {
    const sources = parseMediaSources(
      "image|https://a.example/img; video|https://b.example/video\nany|https://c.example/x",
    );
    expect(sources).toEqual([
      { kind: "image", url: "https://a.example/img" },
      { kind: "video", url: "https://b.example/video" },
      { kind: "any", url: "https://c.example/x" },
    ]);
  });

  it("没写类型按 any", () => {
    expect(parseMediaSources("https://a.example/random")).toEqual([
      { kind: "any", url: "https://a.example/random" },
    ]);
  });

  it("非法类型当 any,空条目忽略", () => {
    expect(parseMediaSources("gif|https://a.example/x;; ;")).toEqual([
      { kind: "any", url: "https://a.example/x" },
    ]);
  });

  it("URL 里带竖线也不截断", () => {
    expect(parseMediaSources("video|https://a.example/play?x=1|2")[0].url).toBe(
      "https://a.example/play?x=1|2",
    );
  });
});

describe("sniffFormat", () => {
  it("识别支持的格式", () => {
    expect(sniffFormat(PNG_HEAD)).toBe("png");
    expect(sniffFormat(JPEG_HEAD)).toBe("jpeg");
    expect(sniffFormat(MP4_HEAD)).toBe("mp4");
  });

  it("识别不支持但能看出来的格式", () => {
    expect(sniffFormat(GIF_HEAD)).toBe("gif");
    expect(sniffFormat(WEBP_HEAD)).toBe("webp");
  });

  it("魔数优先于 content-type", () => {
    expect(sniffFormat(PNG_HEAD, "application/octet-stream")).toBe("png");
    expect(sniffFormat(HTML, "text/html")).toBe("unknown");
  });

  it("没有魔数时退回 content-type", () => {
    expect(sniffFormat(new Uint8Array(), "image/jpeg")).toBe("jpeg");
    expect(sniffFormat(new Uint8Array(), "video/mp4")).toBe("mp4");
  });

  it("空字节和随机文本都算 unknown", () => {
    expect(sniffFormat(new Uint8Array())).toBe("unknown");
    expect(sniffFormat(HTML)).toBe("unknown");
  });
});

describe("格式映射", () => {
  it("png/jpeg 是图片,mp4 是视频,gif/webp 不支持", () => {
    expect(mediaKindOf("png")).toBe("image");
    expect(mediaKindOf("jpeg")).toBe("image");
    expect(mediaKindOf("mp4")).toBe("video");
    expect(mediaKindOf("gif")).toBeNull();
    expect(mediaKindOf("webp")).toBeNull();
    expect(mediaKindOf("unknown")).toBeNull();
  });

  it("file_type 与扩展名对应", () => {
    expect(fileTypeOf("png")).toBe(1);
    expect(fileTypeOf("jpeg")).toBe(1);
    expect(fileTypeOf("mp4")).toBe(2);
    expect(fileTypeOf("webp")).toBeNull();
    expect(extOf("jpeg")).toBe("jpg");
    expect(extOf("mp4")).toBe("mp4");
  });
});

describe("extractMediaUrl", () => {
  it("取顶层 url 字段", () => {
    expect(extractMediaUrl({ url: "https://cdn.example/a.mp4" })).toBe("https://cdn.example/a.mp4");
  });

  it("取嵌套与数组里的地址", () => {
    expect(extractMediaUrl({ data: [{ video_url: "https://cdn.example/v.mp4" }] })).toBe(
      "https://cdn.example/v.mp4",
    );
  });

  it("多个候选时优先像媒体的那个", () => {
    const payload = {
      homepage: "https://site.example/",
      cover: "https://cdn.example/cover.jpg",
      src: "https://cdn.example/play.mp4",
    };
    expect(extractMediaUrl(payload)).toBe("https://cdn.example/play.mp4");
  });

  it("相对路径按接口地址补全", () => {
    expect(extractMediaUrl({ url: "/videos/1.mp4" }, "https://api.example/random")).toBe(
      "https://api.example/videos/1.mp4",
    );
  });

  it("没有可用地址返回 null", () => {
    expect(extractMediaUrl({ ok: true, id: 3, msg: "hello" })).toBeNull();
    expect(extractMediaUrl("just text")).toBeNull();
    expect(extractMediaUrl(null)).toBeNull();
  });
});

describe("toBase64", () => {
  it("与 atob 往返一致", () => {
    const bytes = new Uint8Array(70000).map((_, i) => i % 256);
    const b64 = toBase64(bytes);
    expect(typeof b64).toBe("string");
    const back = atob(b64);
    expect(back.length).toBe(bytes.length);
    expect(back.charCodeAt(0)).toBe(bytes[0]);
    expect(back.charCodeAt(65537)).toBe(bytes[65537]);
  });
});

describe("pickCandidates", () => {
  const sources = [
    { kind: "image" as const, url: "i" },
    { kind: "video" as const, url: "v" },
    { kind: "any" as const, url: "a" },
  ];

  it("按类型筛选,any 两边都能用", () => {
    expect(pickCandidates(sources, "image")).toEqual([
      { kind: "image", url: "i" },
      { kind: "any", url: "a" },
    ]);
    expect(pickCandidates(sources, "video")).toEqual([
      { kind: "video", url: "v" },
      { kind: "any", url: "a" },
    ]);
  });

  it("不限类型返回全部", () => {
    expect(pickCandidates(sources, "")).toHaveLength(3);
  });
});

describe("resolveMedia", () => {
  const respond = (body: BodyInit | null, headers: Record<string, string>): FetchLike => {
    return async () => new Response(body, { status: 200, headers });
  };

  it("接口直接返回 png 时带回二进制", async () => {
    const media = await resolveMedia(
      respond(PNG_HEAD, { "content-type": "image/png" }),
      "https://api.example/random",
    );
    expect(media.format).toBe("png");
    expect(media.kind).toBe("image");
    expect(media.bytes?.length).toBe(PNG_HEAD.length);
    expect(media.url).toBe("https://api.example/random");
  });

  it("接口返回 JSON 时取其中的 URL 再拉一次", async () => {
    const requested: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      requested.push(url);
      if (url.endsWith("/json")) {
        return new Response(JSON.stringify({ data: { url: "https://cdn.example/a.mp4" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(MP4_HEAD, { status: 200, headers: { "content-type": "video/mp4" } });
    };
    const media = await resolveMedia(fetchFn, "https://api.example/json");
    expect(requested).toEqual(["https://api.example/json", "https://cdn.example/a.mp4"]);
    expect(media.format).toBe("mp4");
    expect(media.kind).toBe("video");
    expect(media.bytes?.length).toBe(MP4_HEAD.length);
  });

  it("文件超过直传上限时只给 URL 不带二进制", async () => {
    const big = new Uint8Array(3 * 1024 * 1024 + 10);
    big.set(PNG_HEAD, 0);
    const media = await resolveMedia(
      respond(big, { "content-type": "image/png" }),
      "https://api.example/big",
    );
    expect(media.format).toBe("png");
    expect(media.bytes).toBeNull();
    expect(media.url).toBe("https://api.example/big");
  });

  it("content-length 声明超大时不下载内容", async () => {
    const media = await resolveMedia(
      respond(null, {
        "content-type": "video/mp4",
        "content-length": String(50 * 1024 * 1024),
      }),
      "https://api.example/huge",
    );
    expect(media.format).toBe("mp4");
    expect(media.kind).toBe("video");
    expect(media.bytes).toBeNull();
  });

  it("返回 HTML 或未知格式时报错", async () => {
    await expect(
      resolveMedia(respond(HTML, { "content-type": "text/html" }), "https://api.example/x"),
    ).rejects.toThrow("html");
    await expect(
      resolveMedia(respond(HTML, { "content-type": "text/plain" }), "https://api.example/x"),
    ).rejects.toThrow("unknown format");
  });

  it("HTTP 非 2xx 报错", async () => {
    const fetchFn: FetchLike = async () => new Response("nope", { status: 404 });
    await expect(resolveMedia(fetchFn, "https://api.example/x")).rejects.toThrow("http 404");
  });

  it("JSON 里没有 URL 报错", async () => {
    const fetchFn: FetchLike = async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    await expect(resolveMedia(fetchFn, "https://api.example/x")).rejects.toThrow("no url");
  });
});
