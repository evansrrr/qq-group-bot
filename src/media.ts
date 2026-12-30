import type { Env } from "./env";
import { sendGroupMedia, uploadGroupMedia } from "./qq";

/**
 * 随机图 / 随机视频:从配置的第三方接口取一个媒体文件,发到群里。
 *
 * 接口地址由 MEDIA_APIS 环境变量配置,格式:
 *   [image|video|any]|<url>
 * 多条用分号或换行分隔,例如:
 *   image|https://example.com/api/random-image;video|https://example.com/api/random-video
 *
 * 接口可以是:
 *   - 直接返回图片/视频二进制(200 + image/* 或 video/*)
 *   - 302 跳到实际文件地址(跟随重定向)
 *   - 返回 JSON,里面带一个媒体 URL(取最像媒体的那个)
 *
 * QQ 只支持 png/jpg 图片与 mp4 视频。小于 3MB 的文件直接 base64 上传;
 * 更大的文件不下载,把最终 URL 交给 QQ 平台自己拉(平台下载转存)。
 */

export type MediaKind = "image" | "video";
export type MediaFormat = "png" | "jpeg" | "mp4" | "gif" | "webp" | "unknown";

export interface MediaSource {
  kind: MediaKind | "any";
  url: string;
}

export interface ResolvedMedia {
  format: MediaFormat;
  kind: MediaKind | null;
  /** 最终可交给 QQ 平台下载的 URL(服务端重定向后的地址) */
  url: string;
  /** 不超过直传上限时带二进制;太大时为 null,改走 URL 上传 */
  bytes: Uint8Array | null;
}

export interface MediaRequest {
  groupId: string;
  msgId: string;
  /** 想要图片还是视频;空串表示不限 */
  want: MediaKind | "";
}

export interface MediaResult {
  ok: boolean;
  /** 失败时给群里看的一句话 */
  message: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** 直传上限:QQ file_data 限制 5MB(base64 后会膨胀),留出余量 */
const MAX_DIRECT_BYTES = 3 * 1024 * 1024;
/** JSON 里套 URL 的最大层数,防绕圈 */
const MAX_RESOLVE_DEPTH = 2;
const FETCH_TIMEOUT_MS = 15000;

export function parseMediaSources(raw?: string): MediaSource[] {
  if (!raw) return [];
  const out: MediaSource[] = [];
  for (const item of raw.split(/[;\n\r]+/)) {
    const line = item.trim();
    if (!line) continue;
    const sep = line.indexOf("|");
    if (sep > 0) {
      const head = line.slice(0, sep).trim().toLowerCase();
      const url = line.slice(sep + 1).trim();
      if (!url) continue;
      out.push({ kind: head === "image" || head === "video" ? head : "any", url });
    } else {
      out.push({ kind: "any", url: line });
    }
  }
  return out;
}

function ascii(bytes: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = start; i < start + len && i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/** 按文件头判断真实格式(接口的 content-type 经常不准,优先看魔数) */
export function sniffFormat(bytes: Uint8Array, contentType = ""): MediaFormat {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (bytes.length >= 4 && ascii(bytes, 0, 4) === "GIF8") return "gif";
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return "webp";
  }
  if (bytes.length >= 8) {
    const box = ascii(bytes, 4, 4);
    if (box === "ftyp" || box === "styp" || box === "moov" || box === "mdat" || box === "moof") {
      return "mp4";
    }
  }
  const ct = contentType.toLowerCase();
  if (ct.includes("image/png")) return "png";
  if (ct.includes("image/jpeg") || ct.includes("image/jpg")) return "jpeg";
  if (ct.includes("image/gif")) return "gif";
  if (ct.includes("image/webp")) return "webp";
  if (ct.includes("video/mp4")) return "mp4";
  return "unknown";
}

export function mediaKindOf(format: MediaFormat): MediaKind | null {
  if (format === "png" || format === "jpeg") return "image";
  if (format === "mp4") return "video";
  return null;
}

/** QQ 富媒体 file_type:1 图片,2 视频 */
export function fileTypeOf(format: MediaFormat): 1 | 2 | null {
  const kind = mediaKindOf(format);
  if (kind === "image") return 1;
  if (kind === "video") return 2;
  return null;
}

export function extOf(format: MediaFormat): string {
  if (format === "jpeg") return "jpg";
  return format === "unknown" ? "bin" : format;
}

function scoreCandidate(raw: string): number {
  const s = raw.toLowerCase();
  // 视频给更高分:很多接口同时带封面图,要的是正片
  if (/\.(mp4|m4v|mov)(\?|$)/.test(s)) return 4;
  if (/\.(jpe?g|png|gif|webp)(\?|$)/.test(s)) return 3;
  if (s.includes("video") || s.includes("mp4")) return 2;
  if (s.includes("image") || s.includes("img") || s.includes("pic") || s.includes("photo")) return 2;
  return 1;
}

/** 从 JSON 响应里找最像媒体文件的 URL(绝对地址或相对路径) */
export function extractMediaUrl(payload: unknown, base?: string): string | null {
  const candidates: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    if (depth > 6 || node == null) return;
    if (typeof node === "string") {
      const v = node.trim();
      if (/^https?:\/\//i.test(v) || v.startsWith("//") || (v.startsWith("/") && v.length > 1)) {
        candidates.push(v);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node === "object") {
      for (const v of Object.values(node as Record<string, unknown>)) walk(v, depth + 1);
    }
  };
  walk(payload, 0);

  let best: { url: string; score: number } | null = null;
  for (const c of candidates) {
    let full: string;
    try {
      full = new URL(c, base ?? "http://localhost").toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(full)) continue;
    const score = scoreCandidate(c);
    if (!best || score > best.score) best = { url: full, score };
  }
  return best?.url ?? null;
}

/** 读取响应体,最多读 limit 字节;超过时截断并取消流,避免把大视频整个读进内存 */
async function readUpTo(res: Response, limit: number): Promise<Uint8Array> {
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer());
    return all.length > limit ? all.subarray(0, limit) : all;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.length === 0) continue;
    const remain = limit - total;
    const slice = value.length > remain ? value.subarray(0, remain) : value;
    chunks.push(slice);
    total += slice.length;
    if (value.length > remain) break;
  }
  try {
    await reader.cancel();
  } catch {
    // 流已结束或已断开,忽略
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * 拉取一个媒体接口,返回格式和内容。
 * 文件不超过 MAX_DIRECT_BYTES 时带回 bytes,否则 bytes 为 null、由调用方走 URL 上传。
 */
export async function resolveMedia(
  fetchFn: FetchLike,
  sourceUrl: string,
  depth = 0,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<ResolvedMedia> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(sourceUrl, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        Accept: "image/*,video/*,application/json;q=0.9,*/*;q=0.8",
        "User-Agent": "qq-group-bot/1.0",
      },
    });
    if (!res.ok) throw new Error(`media api http ${res.status}`);
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    const finalUrl = res.url || sourceUrl;

    if (ct.includes("json")) {
      if (depth >= MAX_RESOLVE_DEPTH) throw new Error("media api json too deep");
      const payload = await res.json().catch(() => null);
      const next = extractMediaUrl(payload, finalUrl);
      if (!next) throw new Error("media api json has no url");
      return resolveMedia(fetchFn, next, depth + 1, timeoutMs);
    }
    if (ct.includes("text/html")) throw new Error("media api returned html");

    const lenHeader = Number(res.headers.get("content-length") ?? NaN);
    if (Number.isFinite(lenHeader) && lenHeader > MAX_DIRECT_BYTES) {
      // 太大,不下载了:交给 QQ 平台按 URL 自己拉
      await res.body?.cancel().catch(() => {});
      const format = sniffFormat(new Uint8Array(), ct);
      return { format, kind: mediaKindOf(format), url: finalUrl, bytes: null };
    }

    const buf = await readUpTo(res, MAX_DIRECT_BYTES + 1);
    const format = sniffFormat(buf, ct);
    if (format === "unknown") {
      // 少数接口用 text/plain 返回 JSON,再按 JSON 试一次拿到媒体地址
      if (depth < MAX_RESOLVE_DEPTH) {
        try {
          const payload = JSON.parse(new TextDecoder().decode(buf));
          const next = extractMediaUrl(payload, finalUrl);
          if (next) return resolveMedia(fetchFn, next, depth + 1, timeoutMs);
        } catch {
          // 不是 JSON,按未知格式报错
        }
      }
      throw new Error(`media api returned unknown format (${ct || "no content-type"})`);
    }
    if (buf.length > MAX_DIRECT_BYTES) {
      return { format, kind: mediaKindOf(format), url: finalUrl, bytes: null };
    }
    return { format, kind: mediaKindOf(format), url: finalUrl, bytes: buf };
  } finally {
    clearTimeout(timer);
  }
}

/** base64 编码;按块转,避免大数组展开爆栈 */
export function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** 按请求类型筛候选源;请求不限时返回全部 */
export function pickCandidates(sources: MediaSource[], want: MediaKind | ""): MediaSource[] {
  if (!want) return [...sources];
  return sources.filter((s) => s.kind === want || s.kind === "any");
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function failureText(lastError: string): string {
  if (/850019|unsupported format|unknown format|gif|webp/.test(lastError)) {
    return "接口给的文件 QQ 发不了,只支持 png/jpg 图片和 mp4 视频。";
  }
  return "图库接口没返回能用的文件,等会儿再试。";
}

/** 取一个随机媒体并发到群里;依次尝试候选源,全部失败才回报错误话术 */
export async function sendRandomMedia(
  env: Env,
  req: MediaRequest,
  fetchFn: FetchLike = fetch,
): Promise<MediaResult> {
  const sources = parseMediaSources(env.MEDIA_APIS);
  if (sources.length === 0) {
    return { ok: false, message: "还没给我配图库接口,发不了。" };
  }
  const candidates = shuffle(pickCandidates(sources, req.want));
  if (candidates.length === 0) {
    return {
      ok: false,
      message: req.want === "video" ? "没配视频接口。" : "没配图片接口。",
    };
  }

  let lastError = "";
  for (const source of candidates.slice(0, 3)) {
    try {
      const media = await resolveMedia(fetchFn, source.url);
      if (!media.kind || (req.want && media.kind !== req.want)) {
        lastError = `unsupported format ${media.format} kind=${media.kind ?? "none"}`;
        continue;
      }
      const fileType = fileTypeOf(media.format);
      if (!fileType) {
        lastError = `unsupported format ${media.format}`;
        continue;
      }
      const fileInfo = media.bytes
        ? await uploadGroupMedia(env, req.groupId, {
            fileType,
            fileData: toBase64(media.bytes),
            fileName: `random.${extOf(media.format)}`,
          })
        : await uploadGroupMedia(env, req.groupId, { fileType, url: media.url });
      await sendGroupMedia(env, req.groupId, fileInfo, req.msgId, 1);
      return { ok: true, message: "" };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.error(`media source failed (${source.url}):`, err);
    }
  }
  return { ok: false, message: failureText(lastError) };
}
