import type { Env } from "./env";

interface TokenCache {
  token: string;
  expiresAt: number;
}

let tokenCache: TokenCache | null = null;

export async function getAccessToken(env: Env): Promise<string> {
  // 提前 60s 视为过期
  if (tokenCache && Date.now() < tokenCache.expiresAt - 60_000) {
    return tokenCache.token;
  }
  const base = env.QQ_API_BASE ?? "https://api.bot.qq.com";
  const res = await fetch(`${base}/app/getAppAccessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId: env.QQ_APP_ID, clientSecret: env.QQ_BOT_SECRET }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number | string;
    code?: number;
    message?: string;
  };
  if (!data.access_token) {
    throw new Error(`getAppAccessToken failed: code=${data.code} message=${data.message}`);
  }
  tokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in ?? 7200) * 1000,
  };
  return tokenCache.token;
}

/** 发送群消息。msgId 为被动回复来源消息 ID(5 分钟内有效),msgSeq 用于对同一消息多次回复 */
export async function sendGroupMessage(
  env: Env,
  groupOpenId: string,
  content: string,
  msgId: string,
  msgSeq: number,
): Promise<void> {
  const base = env.QQ_API_BASE ?? "https://api.bot.qq.com";
  const token = await getAccessToken(env);
  const res = await fetch(`${base}/v2/groups/${groupOpenId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `QQBot ${token}`,
    },
    body: JSON.stringify({ msg_type: 0, content, msg_id: msgId, msg_seq: msgSeq }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    err_code?: number;
    message?: string;
    trace_id?: string;
  };
  if (!res.ok || (data.err_code !== undefined && data.err_code !== 0)) {
    throw new Error(
      `sendGroupMessage failed: http=${res.status} err_code=${data.err_code} message=${data.message} trace_id=${data.trace_id}`,
    );
  }
}

/**
 * 主动发群消息(不带 msg_id)。
 * 需要机器人账号有「主动消息」额度,额度用尽或未开通时平台会返回错误码,由调用方决定是否降级。
 */
export async function sendActiveGroupMessage(
  env: Env,
  groupOpenId: string,
  content: string,
): Promise<void> {
  const base = env.QQ_API_BASE ?? "https://api.bot.qq.com";
  const token = await getAccessToken(env);
  const res = await fetch(`${base}/v2/groups/${groupOpenId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `QQBot ${token}`,
    },
    body: JSON.stringify({ msg_type: 0, content }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    err_code?: number;
    message?: string;
    trace_id?: string;
  };
  if (!res.ok || (data.err_code !== undefined && data.err_code !== 0)) {
    throw new Error(
      `sendActiveGroupMessage failed: http=${res.status} err_code=${data.err_code} message=${data.message} trace_id=${data.trace_id}`,
    );
  }
}

export interface MediaUploadParams {
  /** 1=图片 2=视频(QQ 只支持 png/jpg 与 mp4) */
  fileType: 1 | 2;
  /** base64 编码的文件内容,与 url 二选一;上限 5MB */
  fileData?: string;
  /** 公网可访问的媒体地址,平台自行下载转存 */
  url?: string;
  /** 二进制上传时必填 */
  fileName?: string;
}

/** 上传群聊富媒体,返回 file_info(给 msg_type=7 的 media 字段用) */
export async function uploadGroupMedia(
  env: Env,
  groupOpenId: string,
  params: MediaUploadParams,
): Promise<string> {
  const base = env.QQ_API_BASE ?? "https://api.bot.qq.com";
  const token = await getAccessToken(env);
  const body: Record<string, unknown> = {
    file_type: params.fileType,
    srv_send_msg: false,
  };
  if (params.fileData) {
    body.file_data = params.fileData;
    body.file_name = params.fileName ?? "random";
  }
  if (params.url) body.url = params.url;
  const res = await fetch(`${base}/v2/groups/${groupOpenId}/files`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `QQBot ${token}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as {
    file_info?: string;
    err_code?: number;
    message?: string;
    trace_id?: string;
  };
  if (!res.ok || (data.err_code !== undefined && data.err_code !== 0) || !data.file_info) {
    throw new Error(
      `uploadGroupMedia failed: http=${res.status} err_code=${data.err_code} message=${data.message} trace_id=${data.trace_id}`,
    );
  }
  return data.file_info;
}

/** 发送富媒体群消息(msg_type=7),file_info 来自 uploadGroupMedia */
export async function sendGroupMedia(
  env: Env,
  groupOpenId: string,
  fileInfo: string,
  msgId: string,
  msgSeq: number,
): Promise<void> {
  const base = env.QQ_API_BASE ?? "https://api.bot.qq.com";
  const token = await getAccessToken(env);
  const res = await fetch(`${base}/v2/groups/${groupOpenId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `QQBot ${token}`,
    },
    body: JSON.stringify({
      msg_type: 7,
      media: { file_info: fileInfo },
      msg_id: msgId,
      msg_seq: msgSeq,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    err_code?: number;
    message?: string;
    trace_id?: string;
  };
  if (!res.ok || (data.err_code !== undefined && data.err_code !== 0)) {
    throw new Error(
      `sendGroupMedia failed: http=${res.status} err_code=${data.err_code} message=${data.message} trace_id=${data.trace_id}`,
    );
  }
}
