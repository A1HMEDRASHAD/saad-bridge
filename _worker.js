/* ==========================================================================
   جسر منصة «ص» السحابي (saad-bridge) — الإصدار الرسمي v3.0.0
   - استئناف التحميل الجزئي (HTTP Range / 206 Partial Content) للكتب والبودكاست
   - إرسال الإشعارات الفورية (FCM HTTP v1) عبر Web Crypto بدون مكتبات خارجية
   - بوابة البودكاست العربي والعالمي (iTunes + RSS Parser) مع كاش طرفي سريع
   - الروابط الذكية (/go/:type/:id) وملف التحقق من روابط أندرويد (assetlinks.json)
   ========================================================================== */

const DEFAULT_PROJECT_ID = "saad-app01";
const DEFAULT_ADMIN_EMAIL = "rawialshamal@gmail.com";
const DEFAULT_SHA256 = "0F:72:16:66:6A:E2:C1:FA:3D:06:7A:CA:55:AE:25:B7:0C:40:06:23:5F:35:B4:9C:04:19:B5:C1:AB:BA:86:8D";
const ANDROID_PACKAGE = "com.saad.reader";

let cachedFcmToken = { token: "", expiresAt: 0 };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Range",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Book-Format, X-Preview-Percent"
};

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS, ...extraHeaders }
  });
}

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "0.0.0.0" ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      h.endsWith(".local")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/* ==========================================================================
   1. أدوات Firestore REST و التحقق من هوية المشرف
   ========================================================================== */

function parseFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(parseFirestoreValue);
  if ("mapValue" in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) out[k] = parseFirestoreValue(v);
    return out;
  }
  return null;
}

async function fetchFirestoreDoc(env, docPath) {
  const pid = env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID;
  const url = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, { cf: { cacheTtl: 60 } }).catch(() => null);
  if (!res || !res.ok) return null;
  const json = await res.json().catch(() => null);
  if (!json?.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(json.fields)) out[k] = parseFirestoreValue(v);
  return out;
}

async function verifyAdminRequest(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  const idToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!idToken) return { ok: false, error: "مطلوب رمز تحقق (Bearer Token)." };

  const apiKey = env.FIREBASE_WEB_API_KEY || "AIzaSyDb6xRfUCCyU5fsV-_uKrZF6Xnxsaw7dSg";
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (!res.ok) return { ok: false, error: "انتهت صلاحية الجلسة أو رمز التحقق غير صالح." };

  const data = await res.json();
  const email = String(data?.users?.[0]?.email || "").trim().toLowerCase();
  if (!email) return { ok: false, error: "لم يُعثر على البريد الإلكتروني في الرمز." };

  const mainAdmin = String(env.SAAD_ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL).trim().toLowerCase();
  if (email === mainAdmin) return { ok: true, email };

  const accessDoc = await fetchFirestoreDoc(env, "settings/access");
  const backups = Array.isArray(accessDoc?.backupAdmins)
    ? accessDoc.backupAdmins.map((e) => String(e || "").trim().toLowerCase())
    : [];
  if (backups.includes(email)) return { ok: true, email };

  return { ok: false, error: "هذا الإجراء متاح لحساب الإدارة فقط." };
}

/* ==========================================================================
   2. محرك إشعارات Firebase Cloud Messaging (FCM HTTP v1) عبر Web Crypto
   ========================================================================== */

function base64UrlEncode(input) {
  let bytes;
  if (typeof input === "string") bytes = new TextEncoder().encode(input);
  else bytes = new Uint8Array(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem) {
  const clean = String(pem || "")
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(clean);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

async function getFcmAccessToken(env) {
  const now = Date.now();
  if (cachedFcmToken.token && cachedFcmToken.expiresAt > now + 60000) {
    return cachedFcmToken.token;
  }
  if (!env.FCM_CLIENT_EMAIL || !env.FCM_PRIVATE_KEY) {
    throw new Error("لم يتم إعداد متغيرات FCM_CLIENT_EMAIL و FCM_PRIVATE_KEY في Cloudflare بعد.");
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(JSON.stringify({
    iss: env.FCM_CLIENT_EMAIL,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat,
    exp
  }));

  const signingInput = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(env.FCM_PRIVATE_KEY),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));
  const jwt = `${signingInput}.${base64UrlEncode(sig)}`;

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });
  const tokenJson = await tokenRes.json();
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || "تعذّر استخراج رمز الوصول لخدمة FCM.");
  }

  cachedFcmToken = {
    token: tokenJson.access_token,
    expiresAt: now + (Number(tokenJson.expires_in) || 3500) * 1000
  };
  return cachedFcmToken.token;
}

async function handlePushSend(request, env) {
  const authCheck = await verifyAdminRequest(request, env);
  if (!authCheck.ok) return jsonResp({ ok: false, error: authCheck.error }, 403);

  const body = await request.json().catch(() => null);
  if (!body?.title || !body?.body) {
    return jsonResp({ ok: false, error: "العنوان ونص الإشعار مطلوبان." }, 400);
  }

  const rawTopic = String(body.topic || "saad_all").trim().replace(/[^a-zA-Z0-9\-_.~%]/g, "_");
  const topic = rawTopic || "saad_all";
  const pid = env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID;

  try {
    const accessToken = await getFcmAccessToken(env);
    const payload = {
      message: {
        topic,
        notification: {
          title: String(body.title).slice(0, 120),
          body: String(body.body).slice(0, 320)
        },
        android: {
          priority: "high",
          notification: {
            channel_id: "saad_general_channel",
            sound: "default",
            click_action: "FCM_PLUGIN_ACTIVITY"
          }
        },
        data: {
          openType: String(body.openType || "app"),
          openId: String(body.openId || ""),
          title: String(body.title).slice(0, 120),
          body: String(body.body).slice(0, 320)
        }
      }
    };

    const fcmRes = await fetch(`https://fcm.googleapis.com/v1/projects/${pid}/messages:send`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    const fcmJson = await fcmRes.json().catch(() => ({}));
    if (!fcmRes.ok) {
      return jsonResp({ ok: false, error: fcmJson?.error?.message || `فشل FCM (${fcmRes.status})` }, 502);
    }

    return jsonResp({ ok: true, topic, messageId: fcmJson.name || "" });
  } catch (err) {
    return jsonResp({ ok: false, error: err.message, fcmNotConfigured: /FCM_CLIENT_EMAIL/.test(err.message) }, 500);
  }
}

/* ==========================================================================
   3. بوابة البودكاست + البث واستئناف التحميل الجزئي (HTTP Range)
   ========================================================================== */

function decodeEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pickTag(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? decodeEntities(m[1]) : "";
}

function parseRssFeedText(xml) {
  const channelPart = (xml.split(/<item[\s>]/i)[0] || xml);
  const title = pickTag(channelPart, "title") || "بودكاست";
  const description = pickTag(channelPart, "description") || pickTag(channelPart, "itunes:summary");
  const imgMatch =
    channelPart.match(/<itunes:image[^>]+href=["']([^"']+)["']/i) ||
    channelPart.match(/<image>[\s\S]*?<url>([\s\S]*?)<\/url>/i);
  const image = imgMatch ? decodeEntities(imgMatch[1]) : "";

  const itemBlocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const episodes = [];

  for (let i = 0; i < Math.min(itemBlocks.length, 60); i++) {
    const blk = itemBlocks[i];
    const encMatch = blk.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
    const audioUrl = encMatch ? encMatch[1].replace(/&amp;/g, "&") : "";
    if (!audioUrl) continue;

    const epTitle = pickTag(blk, "title") || `الحلقة ${i + 1}`;
    const epDesc = (pickTag(blk, "description") || pickTag(blk, "itunes:summary")).slice(0, 600);
    const pubDate = pickTag(blk, "pubDate");
    const duration = pickTag(blk, "itunes:duration");
    const epImgMatch = blk.match(/<itunes:image[^>]+href=["']([^"']+)["']/i);
    const epImage = epImgMatch ? decodeEntities(epImgMatch[1]) : image;
    const guid = pickTag(blk, "guid") || audioUrl;

    let hash = 0;
    for (let c = 0; c < guid.length; c++) hash = ((hash << 5) - hash + guid.charCodeAt(c)) | 0;
    const id = `ep_${Math.abs(hash).toString(36)}_${i}`;

    episodes.push({ id, title: epTitle, description: epDesc, audioUrl, pubDate, duration, image: epImage });
  }

  return { podcast: { title, description, image }, episodes };
}

async function handlePodcastItunes(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "SaadReaderBridge/3.0", "Accept": "application/json" },
    cf: { cacheTtl: 1800 }
  });
  if (!res.ok) return jsonResp({ ok: false, error: `iTunes ${res.status}` }, 502);
  const data = await res.json();
  const seen = new Set();
  const results = [];
  for (const it of data?.results || []) {
    if (!it?.feedUrl) continue;
    const id = String(it.collectionId || it.trackId || it.feedUrl);
    if (seen.has(id)) continue;
    seen.add(id);
    results.push({
      id,
      title: it.collectionName || it.trackName || "بودكاست",
      author: it.artistName || "",
      artwork: it.artworkUrl600 || it.artworkUrl100 || "",
      feedUrl: it.feedUrl,
      genre: it.primaryGenreName || ""
    });
  }
  return jsonResp({ ok: true, results }, 200, { "Cache-Control": "public, max-age=1800" });
}

async function handleStreamWithRange(request, targetUrl, extraHeaders = {}) {
  if (!isSafeHttpUrl(targetUrl)) {
    return jsonResp({ ok: false, error: "رابط المصدر غير صالح." }, 400);
  }

  const upstreamHeaders = new Headers({
    "User-Agent": "Mozilla/5.0 (compatible; SaadReader/3.0)"
  });
  const reqRange = request.headers.get("Range");
  if (reqRange) upstreamHeaders.set("Range", reqRange);

  const upstream = await fetch(targetUrl, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: upstreamHeaders,
    redirect: "follow"
  });

  if (!upstream.ok && upstream.status !== 206) {
    return jsonResp({ ok: false, error: `تعذّر جلب الملف من المصدر (${upstream.status})` }, upstream.status);
  }

  const outHeaders = new Headers(CORS_HEADERS);
  const copyList = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];
  for (const h of copyList) {
    const v = upstream.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  if (!outHeaders.has("accept-ranges")) outHeaders.set("Accept-Ranges", "bytes");
  for (const [k, v] of Object.entries(extraHeaders)) outHeaders.set(k, v);

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: outHeaders
  });
}

/* ==========================================================================
   4. الروابط الذكية (/go/...) وملف assetlinks.json لأندرويد
   ========================================================================== */

async function handleAssetLinks(env) {
  const settings = await fetchFirestoreDoc(env, "settings/app");
  const sha256 = String(settings?.androidSha256 || DEFAULT_SHA256).trim();
  const payload = [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: ANDROID_PACKAGE,
      sha256_cert_fingerprints: [sha256]
    }
  }];
  return jsonResp(payload, 200, { "Cache-Control": "public, max-age=300" });
}

async function handleSmartLinkPage(url, env) {
  const parts = url.pathname.split("/").filter(Boolean);
  const openType = decodeURIComponent(parts[1] || "app");
  const openId = decodeURIComponent(parts.slice(2).join("/") || "");
  const titleParam = url.searchParams.get("title") || "تطبيق ص للقراءة والبودكاست";
  const imgParam = url.searchParams.get("img") || "";

  const settings = await fetchFirestoreDoc(env, "settings/app");
  const dlUrl = String(settings?.appDownloadUrl || "").trim();
  const appName = String(settings?.appName || "ص");
  const deepUri = `saad://open?openType=${encodeURIComponent(openType)}&openId=${encodeURIComponent(openId)}`;

  const esc = (s) => String(s || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(titleParam)} — ${esc(appName)}</title>
  <meta property="og:title" content="${esc(titleParam)}">
  <meta property="og:description" content="افتح المحتوى مباشرة داخل تطبيق ${esc(appName)} للأندرويد.">
  ${imgParam ? `<meta property="og:image" content="${esc(imgParam)}">` : ""}
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,sans-serif;background:#f5f2ed;color:#161b22;padding:20px}
    .card{max-width:420px;width:100%;background:#fff;border-radius:24px;padding:28px 22px;text-align:center;box-shadow:0 16px 40px rgba(22,27,34,.1)}
    .logo{width:64px;height:64px;border-radius:18px;background:#1e3a5f;color:#fff;display:grid;place-items:center;margin:0 auto 14px;font-size:2rem;font-weight:800}
    h1{font-size:1.15rem;margin:0 0 8px}
    p{font-size:.9rem;color:#525f70;line-height:1.7;margin:0 0 18px}
    .btn{display:block;padding:13px 18px;border-radius:14px;text-decoration:none;font-weight:700;margin-top:10px}
    .btn-primary{background:#1e3a5f;color:#fff}
    .btn-soft{background:#eae4dc;color:#1e3a5f}
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">${esc(appName.slice(0, 2))}</div>
    <h1>${esc(titleParam)}</h1>
    <p>جاري تحويلك تلقائياً إلى تطبيق «${esc(appName)}»...</p>
    <a class="btn btn-primary" href="${esc(deepUri)}">فتح في تطبيق ${esc(appName)}</a>
    ${dlUrl ? `<a class="btn btn-soft" href="${esc(dlUrl)}">تحميل أحدث إصدار للأندرويد (APK)</a>` : ""}
  </div>
  <script>setTimeout(function(){ window.location.href = ${JSON.stringify(deepUri)}; }, 250);</script>
</body>
</html>`;

  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

/* ==========================================================================
   5. الموجه الرئيسي للطلبات (Fetch Entrypoint)
   ========================================================================== */

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/.well-known/assetlinks.json") {
        return handleAssetLinks(env);
      }

      if (path === "/go" || path.startsWith("/go/")) {
        return handleSmartLinkPage(url, env);
      }

      if (path === "/push/send" && request.method === "POST") {
        return handlePushSend(request, env);
      }

      if (path === "/podcast/top") {
        const cat = (url.searchParams.get("category") || "arabic").toLowerCase();
        const itunesUrl = cat === "global"
          ? "https://itunes.apple.com/search?media=podcast&term=podcast&country=US&limit=32"
          : "https://itunes.apple.com/search?media=podcast&term=%D8%A8%D9%88%D8%AF%D9%83%D8%A7%D8%B3%D8%AA&country=SA&limit=34";
        return handlePodcastItunes(itunesUrl);
      }

      if (path === "/podcast/search") {
        const q = (url.searchParams.get("q") || "").trim();
        if (!q) return jsonResp({ ok: true, results: [] });
        const limit = Math.min(40, Math.max(5, Number(url.searchParams.get("limit")) || 28));
        return handlePodcastItunes(`https://itunes.apple.com/search?media=podcast&term=${encodeURIComponent(q)}&limit=${limit}`);
      }

      if (path === "/podcast/feed") {
        const feedUrl = url.searchParams.get("url") || "";
        if (!isSafeHttpUrl(feedUrl)) return jsonResp({ ok: false, error: "رابط RSS غير صالح." }, 400);
        const res = await fetch(feedUrl, {
          headers: { "User-Agent": "SaadReaderBridge/3.0", "Accept": "application/rss+xml, application/xml, text/xml, */*" },
          cf: { cacheTtl: 600 }
        });
        if (!res.ok) return jsonResp({ ok: false, error: `تعذّر جلب الخلاصة (${res.status})` }, 502);
        const xml = await res.text();
        return jsonResp({ ok: true, ...parseRssFeedText(xml) }, 200, { "Cache-Control": "public, max-age=600" });
      }

      if (path === "/podcast/audio") {
        const audioUrl = url.searchParams.get("url") || "";
        return handleStreamWithRange(request, audioUrl);
      }

      if (path === "/read") {
        const bookId = (url.searchParams.get("bookId") || "").trim();
        if (!bookId) return jsonResp({ ok: false, error: "معرّف الكتاب مطلوب." }, 400);

        if (env.R2_BUCKET) {
          const rangeHeader = request.headers.get("Range");
          let r2Opts = {};
          if (rangeHeader) {
            const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
            if (m) {
              const start = Number(m[1]);
              const end = m[2] ? Number(m[2]) : undefined;
              r2Opts = { range: end !== undefined ? { offset: start, length: end - start + 1 } : { offset: start } };
            }
          }
          const obj = await env.R2_BUCKET.get(bookId, r2Opts);
          if (obj) {
            const headers = new Headers(CORS_HEADERS);
            obj.writeHttpMetadata(headers);
            headers.set("Accept-Ranges", "bytes");
            headers.set("X-Book-Format", bookId.toLowerCase().endsWith(".epub") ? "epub" : "pdf");
            if (r2Opts.range && obj.range) {
              const offset = obj.range.offset || 0;
              const length = obj.range.length || obj.size - offset;
              headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
              headers.set("Content-Length", String(length));
              return new Response(obj.body, { status: 206, headers });
            }
            headers.set("Content-Length", String(obj.size));
            return new Response(obj.body, { status: 200, headers });
          }
        }

        const bookDoc = await fetchFirestoreDoc(env, `books/${encodeURIComponent(bookId)}`);
        const fileUrl = String(bookDoc?.fileUrl || "").trim();
        if (!fileUrl) return jsonResp({ ok: false, error: "لم يُعثر على ملف الكتاب." }, 404);

        const isPreview = url.searchParams.get("preview") === "1";
        const fmt = String(bookDoc?.format || (fileUrl.toLowerCase().includes(".epub") ? "epub" : "pdf"));
        return handleStreamWithRange(request, fileUrl, {
          "X-Book-Format": fmt,
          ...(isPreview ? { "X-Preview-Percent": String(bookDoc?.previewPercent || 10) } : {})
        });
      }

      return jsonResp({ ok: true, service: "saad-bridge", version: "3.0.0" });
    } catch (err) {
      return jsonResp({ ok: false, error: err.message || "خطأ داخلي في الجسر." }, 500);
    }
  }
};
