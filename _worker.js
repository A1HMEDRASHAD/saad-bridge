/**
 * Saad Cloud Bridge v4.0 (Cloudflare Worker)
 * - FCM HTTP v1 (RS256 JWT + Auto \n Fix + Dead Token Reporting)
 * - R2 Streaming with HTTP Range Requests (206) & Full CORS (PDF.js / EPUB / Audio)
 * - Secure CORS Proxy for External Books & Unified Logo Caching
 * - Health Diagnostics Endpoint (/health)
 */

const TOKEN_CACHE = { token: null, exp: 0 };

const MIME_TYPES = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  svg: "image/svg+xml",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  apk: "application/vnd.android.package-archive"
};

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, X-Saad-Client, X-Saad-Filename, X-Admin-Key",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length, Content-Type, ETag",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function jsonResponse(data, request, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...getCorsHeaders(request)
    }
  });
}

function getBucket(env) {
  if (env.SAAD_BUCKET) return env.SAAD_BUCKET;
  if (env.SAAD_R2) return env.SAAD_R2;
  if (env.SAAD_STORAGE) return env.SAAD_STORAGE;
  if (env.BUCKET) return env.BUCKET;
  for (const val of Object.values(env || {})) {
    if (val && typeof val.get === "function" && typeof val.put === "function" && typeof val.head === "function") {
      return val;
    }
  }
  return null;
}

function getProjectId(env) {
  if (env.FCM_PROJECT_ID) return String(env.FCM_PROJECT_ID).trim();
  const email = String(env.FCM_CLIENT_EMAIL || "").trim();
  const match = email.match(/@([^.]+)\.iam\.gserviceaccount\.com$/);
  return match ? match[1] : "saad-app01";
}

function toBase64Url(input) {
  let bytes;
  if (typeof input === "string") {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    bytes = input;
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parsePrivateKeyPem(rawKey) {
  let pem = String(rawKey || "").trim();
  if ((pem.startsWith('"') && pem.endsWith('"')) || (pem.startsWith("'") && pem.endsWith("'"))) {
    pem = pem.slice(1, -1);
  }
  pem = pem.replace(/\\n/g, "\n");
  const base64 = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
    .replace(/-----END [A-Z0-9 ]+-----/g, "")
    .replace(/\s+/g, "");
  if (!base64 || base64.length < 100) {
    throw new Error("المفتاح الخاص FCM_PRIVATE_KEY فارغ أو غير مكتمل.");
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function getGoogleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (TOKEN_CACHE.token && TOKEN_CACHE.exp > now + 120) {
    return TOKEN_CACHE.token;
  }

  const clientEmail = String(env.FCM_CLIENT_EMAIL || "").trim();
  if (!clientEmail) throw new Error("المتغير FCM_CLIENT_EMAIL غير مضبوط في Cloudflare.");

  const keyBuffer = parsePrivateKeyPem(env.FCM_PRIVATE_KEY);
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    keyBuffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const header = { alg: "RS256", typ: "JWT" };
  const claimSet = {
    iss: clientEmail,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  };

  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(claimSet))}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${toBase64Url(signature)}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(jwt)}`
  });

  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`فشل مصادقة Google: ${data.error_description || data.error || res.status}`);
  }

  TOKEN_CACHE.token = data.access_token;
  TOKEN_CACHE.exp = now + (Number(data.expires_in) || 3600);
  return data.access_token;
}

function buildFcmMessage({ title, body, image, data, token, topic }) {
  const cleanData = {};
  if (data && typeof data === "object") {
    for (const [k, v] of Object.entries(data)) {
      if (v !== undefined && v !== null) cleanData[String(k)] = String(v);
    }
  }
  if (title && !cleanData.title) cleanData.title = String(title);
  if (body && !cleanData.body) cleanData.body = String(body);

  const message = {
    notification: {
      title: String(title || "تطبيق ص"),
      body: String(body || "")
    },
    data: cleanData,
    android: {
      priority: "HIGH",
      notification: {
        sound: "default",
        channel_id: "saad_general"
      }
    }
  };

  if (image && String(image).startsWith("http")) {
    message.notification.image = String(image);
    message.android.notification.image = String(image);
  }

  if (token) message.token = String(token);
  else message.topic = String(topic || "saad_all");

  return { message };
}

async function sendSingleFcm(endpoint, accessToken, payload) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { ok: res.ok, status: res.status, json };
}

async function handleNotify(request, env) {
  try {
    const body = await request.json();
    const title = (body.title || "").trim();
    const msgBody = (body.body || "").trim();
    if (!title || !msgBody) {
      return jsonResponse({ ok: false, error: "عنوان الإشعار ونصه مطلوبان." }, request, 400);
    }

    const accessToken = await getGoogleAccessToken(env);
    const projectId = getProjectId(env);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

    const tokens = Array.isArray(body.tokens)
      ? [...new Set(body.tokens.map(t => String(t || "").trim()).filter(Boolean))]
      : [];
    const topic = body.topic !== undefined ? String(body.topic || "").trim() : "saad_all";

    let sent = 0;
    let failed = 0;
    const invalidTokens = [];
    const errors = [];
    let topicResult = null;

    // 1) إرسال للقناة العامة (Topic) إذا طُلبت
    if (topic && body.sendTopic !== false) {
      const r = await sendSingleFcm(
        endpoint,
        accessToken,
        buildFcmMessage({ title, body: msgBody, image: body.image, data: body.data, topic })
      );
      topicResult = r.ok ? "ok" : (r.json?.error?.message || `HTTP ${r.status}`);
      if (r.ok) sent++;
      else {
        failed++;
        errors.push(`Topic(${topic}): ${topicResult}`);
      }
    }

    // 2) إرسال مباشر لقائمة الأجهزة (Tokens) على دفعات متوازية
    const chunkSize = 20;
    for (let i = 0; i < tokens.length; i += chunkSize) {
      const chunk = tokens.slice(i, i + chunkSize);
      const results = await Promise.all(
        chunk.map(async (token) => {
          const r = await sendSingleFcm(
            endpoint,
            accessToken,
            buildFcmMessage({ title, body: msgBody, image: body.image, data: body.data, token })
          );
          return { token, ...r };
        })
      );

      for (const item of results) {
        if (item.ok) {
          sent++;
        } else {
          failed++;
          const errCode = item.json?.error?.details?.[0]?.errorCode || item.json?.error?.status || "";
          const errMsg = item.json?.error?.message || `HTTP ${item.status}`;
          if (errCode === "UNREGISTERED" || errCode === "NOT_FOUND" || /not a valid FCM registration token/i.test(errMsg)) {
            invalidTokens.push(item.token);
          } else if (errors.length < 5) {
            errors.push(errMsg);
          }
        }
      }
    }

    return jsonResponse({
      ok: sent > 0 || (tokens.length === 0 && topicResult === "ok"),
      projectId,
      sent,
      failed,
      topicResult,
      invalidTokens,
      errors
    }, request, 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || String(err) }, request, 500);
  }
}

function detectMime(key, fallback = "application/octet-stream") {
  const clean = String(key || "").split("?")[0].toLowerCase();
  const ext = clean.includes(".") ? clean.split(".").pop() : "";
  return MIME_TYPES[ext] || fallback;
}

function isBlockedHost(hostname) {
  const h = hostname.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h.startsWith("10.") ||
    h.startsWith("192.168.") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  );
}

async function handleProxy(request) {
  const urlObj = new URL(request.url);
  const target = urlObj.searchParams.get("url");
  if (!target) return jsonResponse({ ok: false, error: "المعامل url مطلوب" }, request, 400);

  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch {
    return jsonResponse({ ok: false, error: "رابط غير صالح" }, request, 400);
  }

  if (targetUrl.protocol !== "https:" || isBlockedHost(targetUrl.hostname)) {
    return jsonResponse({ ok: false, error: "رابط غير مسموح به" }, request, 403);
  }

  const upstreamHeaders = new Headers();
  const range = request.headers.get("Range");
  if (range) upstreamHeaders.set("Range", range);
  upstreamHeaders.set("User-Agent", "SaadApp-Bridge/4.0");

  const upstream = await fetch(targetUrl.toString(), {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: upstreamHeaders,
    redirect: "follow"
  });

  const resHeaders = new Headers(getCorsHeaders(request));
  const passHeaders = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];
  for (const h of passHeaders) {
    const v = upstream.headers.get(h);
    if (v) resHeaders.set(h, v);
  }
  if (!resHeaders.has("accept-ranges")) resHeaders.set("Accept-Ranges", "bytes");
  resHeaders.set("Content-Disposition", "inline");
  resHeaders.set("X-Robots-Tag", "noindex, nofollow");
  resHeaders.set("Cache-Control", "public, max-age=3600");

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: resHeaders
  });
}

async function handleR2Get(request, env, rawKey) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse({ ok: false, error: "لم يتم العثور على ربط R2 Bucket." }, request, 500);

  const key = decodeURIComponent(rawKey).replace(/^\/+/, "");
  if (!key) return jsonResponse({ ok: false, error: "اسم الملف مفقود" }, request, 400);

  const cors = getCorsHeaders(request);

  if (request.method === "HEAD") {
    const head = await bucket.head(key);
    if (!head) return jsonResponse({ ok: false, error: "الملف غير موجود" }, request, 404);
    return new Response(null, {
      status: 200,
      headers: {
        ...cors,
        "Content-Type": head.httpMetadata?.contentType || detectMime(key),
        "Content-Length": String(head.size),
        "Accept-Ranges": "bytes",
        "ETag": head.httpEtag,
        "Content-Disposition": "inline",
        "Cache-Control": "public, max-age=3600"
      }
    });
  }

  const hasRange = request.headers.has("Range");
  const object = await bucket.get(key, hasRange ? { range: request.headers } : undefined);
  if (!object) return jsonResponse({ ok: false, error: "الملف غير موجود في التخزين" }, request, 404);

  const headers = new Headers(cors);
  headers.set("Content-Type", object.httpMetadata?.contentType || detectMime(key));
  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", object.httpEtag);
  headers.set("Content-Disposition", "inline");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Cache-Control", "public, max-age=3600");

  if (hasRange && object.range && typeof object.range.offset === "number") {
    const offset = object.range.offset;
    const length = object.range.length ?? (object.size - offset);
    const end = offset + length - 1;
    headers.set("Content-Range", `bytes ${offset}-${end}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { status: 200, headers });
}

async function handleR2Upload(request, env, pathKey) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse({ ok: false, error: "لم يتم العثور على ربط R2 Bucket." }, request, 500);

  const url = new URL(request.url);
  const contentType = request.headers.get("Content-Type") || "";
  let fileBody;
  let finalKey = pathKey ? decodeURIComponent(pathKey).replace(/^\/+/, "") : "";
  let mime = "application/octet-stream";

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") {
      return jsonResponse({ ok: false, error: "لم يتم إرفاق ملف في الحقل file" }, request, 400);
    }
    const folder = String(form.get("folder") || "uploads").replace(/^\/+|\/+$/g, "");
    const customKey = String(form.get("key") || form.get("path") || "").replace(/^\/+/, "");
    const safeName = (file.name || "file.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
    finalKey = customKey || `${folder}/${Date.now()}_${safeName}`;
    mime = file.type || detectMime(finalKey);
    fileBody = file.stream();
  } else {
    const queryKey = url.searchParams.get("key") || request.headers.get("X-Saad-Filename") || `uploads/${Date.now()}.bin`;
    finalKey = finalKey || decodeURIComponent(queryKey).replace(/^\/+/, "");
    mime = contentType || detectMime(finalKey);
    fileBody = request.body;
  }

  await bucket.put(finalKey, fileBody, {
    httpMetadata: { contentType: mime }
  });

  const fileUrl = `${url.origin}/file/${finalKey.split("/").map(encodeURIComponent).join("/")}`;
  return jsonResponse({ ok: true, success: true, key: finalKey, url: fileUrl }, request, 200);
}

async function handleR2Delete(request, env, pathKey) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse({ ok: false, error: "لم يتم العثور على ربط R2 Bucket." }, request, 500);

  const url = new URL(request.url);
  let key = pathKey || url.searchParams.get("key") || "";
  if (!key) {
    try {
      const body = await request.json();
      key = body.key || "";
    } catch {}
  }
  key = decodeURIComponent(String(key)).replace(/^\/+/, "");
  if (!key) return jsonResponse({ ok: false, error: "اسم الملف المراد حذفه مفقود" }, request, 400);

  await bucket.delete(key);
  return jsonResponse({ ok: true, deleted: key }, request, 200);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // 1) فحص صحة الجسر والإشعارات والتخزين
    if (path === "/" || path === "/health") {
      let privateKeyValidFormat = false;
      try {
        parsePrivateKeyPem(env.FCM_PRIVATE_KEY);
        privateKeyValidFormat = true;
      } catch {}
      return jsonResponse({
        ok: true,
        service: "saad-bridge",
        version: "4.0.0",
        projectId: getProjectId(env),
        hasEmail: Boolean(env.FCM_CLIENT_EMAIL),
        hasPrivateKey: Boolean(env.FCM_PRIVATE_KEY),
        privateKeyValidFormat,
        hasR2Bucket: Boolean(getBucket(env)),
        timestamp: new Date().toISOString()
      }, request);
    }

    // 2) إرسال الإشعارات (FCM v1)
    if (request.method === "POST" && (path === "/notify" || path === "/send-notification" || path === "/fcm")) {
      return handleNotify(request, env);
    }

    // 3) وكيل آمن لفتح الكتب والشعار بدون CORS
    if ((request.method === "GET" || request.method === "HEAD") && path === "/proxy") {
      return handleProxy(request);
    }

    // 4) الرفع إلى R2
    if ((request.method === "POST" && (path === "/upload" || path === "/r2/upload")) || request.method === "PUT") {
      const key = path.startsWith("/upload/") ? path.slice(8) : (path === "/upload" || path === "/r2/upload" ? "" : path.slice(1));
      return handleR2Upload(request, env, key);
    }

    // 5) الحذف من R2
    if (request.method === "DELETE" || (request.method === "POST" && path === "/delete")) {
      const key = path.startsWith("/file/") ? path.slice(6) : (path === "/delete" ? "" : path.slice(1));
      return handleR2Delete(request, env, key);
    }

    // 6) قراءة وبث الملفات من R2 (يدعم /file/... و /read/... والمفتاح المباشر)
    if (request.method === "GET" || request.method === "HEAD") {
      const queryKey = url.searchParams.get("key") || url.searchParams.get("file");
      if (queryKey) return handleR2Get(request, env, queryKey);
      let key = path.slice(1);
      if (key.startsWith("file/")) key = key.slice(5);
      else if (key.startsWith("read/")) key = key.slice(5);
      return handleR2Get(request, env, key);
    }

    return jsonResponse({ ok: false, error: "المسار غير موجود" }, request, 404);
  }
};
