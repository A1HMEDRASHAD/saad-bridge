/* ==========================================================================
   منصة «ص» — الجسر السحابي الموحّد v3.0 (saad-bridge/_worker.js)
   Cloudflare Worker + R2 (SAAD_BUCKET) + Firebase Auth & Firestore REST
   - خزنة الكتب المحمية (/upload · /delete · /read · /files) + دعم المعاينة المجانية
   - بوابة البودكاست العربي والعالمي (/podcast/top · /podcast/search · /podcast/feed · /podcast/audio)
   - محرك الروابط العميقة الذكية (/go/app · /go/book/:id · /go/partner/:id · /go/author/:name · /go/podcast/:id)
   - صفحة سياسة الشركاء العامة (/go/partners-policy) + ملف التحقق لأندرويد (/.well-known/assetlinks.json)
   ========================================================================== */

const DEFAULT_PROJECT_ID = "saad-app01";
const DEFAULT_API_KEY = "AIzaSyDb6xRfUCCyU5fsV-_uKrZF6Xnxsaw7dSg";
const PRIMARY_FOUNDER = "rawialshamal@gmail.com";
const DEFAULT_ANDROID_PACKAGE = "com.saad.reader";

const PUBLIC_ASSET_FOLDERS = new Set(["covers", "authors", "branding", "support"]);

const CURATED_ARABIC_PODCAST_TERMS = [
  "فنجان ثمانية",
  "بدون ورق",
  "أريكة بودكاست",
  "أبجورة لبنى الخميس",
  "ساندوتش ورقي",
  "جناية بودكاست",
  "دوباميكافين",
  "كنبة السبت",
  "إيه المشكلة",
  "بزنس بالعربي",
  "سقراط ثمانية",
  "مربع حاتم النجار"
];

const DEFAULT_PARTNERS_POLICY = `1. طبيعة الشراكة مع منصة «ص»
توفّر منصة «ص» بنية قراءة رقمية آمنة ومتكاملة لدور النشر والمكتبات الرقمية والمبادرات الثقافية، لعرض إصداراتها داخل تطبيق أندرويد محمي ضد تصوير الشاشة وتسجيلها، مع مزامنة فورية للكتب والاشتراكات عبر مفتاح API خاص بكل شريك.

2. ما تقدّمه منصة «ص» للشريك
• صفحة مستقلة داخل التطبيق تحمل شعار الشريك ونبذته ورابط موقعه الرسمي وزر متابعة يرسل تنبيهات للقراء فور صدور كل كتاب جديد.
• ربط تلقائي بمفتاح API دون تدخل يدوي؛ أي كتاب أو اشتراك يُضاف أو يُعدّل أو يُحذف من موقع الشريك ينعكس لحظياً في «ص».
• حماية عرض الكتب داخل التطبيق وتقييد عدد الأجهزة المسموح بها لكل مشترك وفق الحد الذي يختاره الشريك.
• ظهور أعمال الشريك ضمن خوارزمية الاكتشاف والبحث الذكي وصفحات المؤلفين.

3. التزامات الشريك وحقوق الملكية
• يقرّ الشريك بامتلاكه حقوق النشر الرقمية لجميع الكتب والملفات المرفوعة عبر حسابه، ويتحمل المسؤولية القانونية الكاملة عن محتواها.
• يحتفظ الشريك بملكيته الكاملة لملفاته وقواعد بياناته واشتراكاته، وتتم عمليات الدفع والاشتراك عبر قنوات الشريك المعتمدة أو وفق الاتفاق المبرم.
• يلتزم الشريك بتوفير ملفات سليمة بصيغة PDF أو EPUB وبيانات دقيقة للعنوان والمؤلف والغلاف.

4. سياسة فك الارتباط العادل وحماية القراء
في حال رغبة أي طرف بإنهاء الاستضافة أو عدم تجديدها، يُفعّل وضع «فك الارتباط التدريجي العادل»: يتوقف ربط الاشتراكات الجديدة فوراً، وتبقى الكتب متاحة للقراءة للمشتركين الحاليين فقط حتى نهاية مدة اشتراكهم السارية، حفظاً لثقة القارئ وحقوقه.

5. التحديث والتواصل
تخضع هذه السياسة للتطوير المستمر بما يخدم الشركاء والقراء، ويمكن التواصل مع إدارة منصة «ص» في أي وقت عبر مركز الدعم أو قنوات الشراكة المعتمدة.`;

/* ==========================================================================
   1. أدوات مساعدة + ترويسات CORS
   ========================================================================== */

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, DELETE, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Range",
    "Access-Control-Expose-Headers": "Content-Type, Content-Length, Content-Range, Accept-Ranges, X-Book-Format, X-Preview-Percent",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function jsonResponse(request, data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...getCorsHeaders(request),
      ...extraHeaders
    }
  });
}

function htmlResponse(html, status = 200, cacheSec = 120) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheSec}`
    }
  });
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function getBucket(env) {
  return env.SAAD_BUCKET || env.BUCKET || env.R2_BUCKET || null;
}

function getFirebaseConfig(env) {
  return {
    projectId: env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID,
    apiKey: env.FIREBASE_API_KEY || DEFAULT_API_KEY
  };
}

function sanitizeSlug(str, fallback = "saad") {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 42) || fallback;
}

function sanitizeFileName(name) {
  const raw = String(name || "book.pdf").trim();
  const dotIdx = raw.lastIndexOf(".");
  const ext = dotIdx > 0 ? raw.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, "") : "";
  const base = sanitizeSlug(dotIdx > 0 ? raw.slice(0, dotIdx) : raw, "file");
  return `${base}${ext}`;
}

function guessContentType(key, fallback = "application/octet-stream") {
  const lower = String(key || "").toLowerCase();
  if (lower.endsWith(".epub")) return "application/epub+zip";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  return fallback;
}

/* ==========================================================================
   2. قراءة Firestore REST + التحقق من مستخدم Firebase والإدارة
   ========================================================================== */

function parseFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("timestampValue" in val) return val.timestampValue;
  if ("nullValue" in val) return null;
  if ("arrayValue" in val) return (val.arrayValue.values || []).map(parseFirestoreValue);
  if ("mapValue" in val) return parseFirestoreFields(val.mapValue.fields || {});
  return null;
}

function parseFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) out[k] = parseFirestoreValue(v);
  return out;
}

async function fetchDoc(env, docPath, idToken = "") {
  const { projectId, apiKey } = getFirebaseConfig(env);
  const qs = !idToken && apiKey ? `?key=${encodeURIComponent(apiKey)}` : "";
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}${qs}`;
  const headers = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const res = await fetch(url, { headers });
  if (!res.ok) return null;
  const json = await res.json().catch(() => null);
  if (!json || !json.fields) return null;
  const id = String(json.name || "").split("/").pop();
  return { id, ...parseFirestoreFields(json.fields) };
}

async function fetchCollection(env, collectionName, idToken = "") {
  const { projectId, apiKey } = getFirebaseConfig(env);
  const keyParam = !idToken && apiKey ? `&key=${encodeURIComponent(apiKey)}` : "";
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}?pageSize=300${keyParam}`;
  const headers = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const res = await fetch(url, { headers });
  if (!res.ok) return [];
  const json = await res.json().catch(() => ({}));
  return (json.documents || []).map((doc) => ({
    id: String(doc.name || "").split("/").pop(),
    ...parseFirestoreFields(doc.fields || {})
  }));
}

async function queryByField(env, collectionName, fieldPath, stringValue, idToken = "") {
  const { projectId, apiKey } = getFirebaseConfig(env);
  const qs = !idToken && apiKey ? `?key=${encodeURIComponent(apiKey)}` : "";
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery${qs}`;
  const headers = { "Content-Type": "application/json" };
  if (idToken) headers["Authorization"] = `Bearer ${idToken}`;

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: "EQUAL",
            value: { stringValue }
          }
        }
      }
    })
  });
  if (!res.ok) return [];
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => r && r.document && r.document.fields)
    .map((r) => ({
      id: String(r.document.name || "").split("/").pop(),
      ...parseFirestoreFields(r.document.fields)
    }));
}

function extractBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  return auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
}

async function verifyFirebaseUser(env, idToken) {
  if (!idToken) return null;
  const { apiKey } = getFirebaseConfig(env);
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const u = data?.users?.[0];
  if (!u || !u.email) return null;
  return { uid: u.localId, email: normalizeEmail(u.email), displayName: u.displayName || "" };
}

async function isAdminUser(env, user, idToken) {
  if (!user?.email) return false;
  if (user.email === PRIMARY_FOUNDER) return true;
  const access = await fetchDoc(env, "settings/access", idToken);
  const backups = Array.isArray(access?.backupAdmins) ? access.backupAdmins.map(normalizeEmail) : [];
  return backups.includes(user.email);
}

function isSubscriptionActive(sub) {
  if (!sub || sub.active === false) return false;
  if (sub.lifetime === true) return true;
  if (!sub.expiresAt) return false;
  const ms = Date.parse(sub.expiresAt);
  return !Number.isNaN(ms) && ms > Date.now();
}

/* ==========================================================================
   3. خزنة الكتب المحمية والأصول (/upload · /delete · /files · /read)
   ========================================================================== */

async function handleUpload(request, env, url) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse(request, { ok: false, error: "حاوية SAAD_BUCKET غير مربوطة." }, 500);

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseUser(env, idToken);
  if (!user) return jsonResponse(request, { ok: false, error: "يرجى تسجيل الدخول أولاً." }, 401);

  const formData = await request.formData().catch(() => null);
  if (!formData) return jsonResponse(request, { ok: false, error: "بيانات الرفع غير صالحة." }, 400);

  const file = formData.get("file");
  if (!file || typeof file.arrayBuffer !== "function") {
    return jsonResponse(request, { ok: false, error: "لم يتم إرفاق ملف." }, 400);
  }

  const folderRaw = String(formData.get("folder") || url.searchParams.get("folder") || "").trim().toLowerCase();
  const isAdmin = await isAdminUser(env, user, idToken);

  // السماح للقراء برفع صور مرفقات الدعم أو طلبات تحديث بيانات المؤلفين فقط في مجلد support
  if (!isAdmin && folderRaw !== "support") {
    return jsonResponse(request, { ok: false, error: "صلاحية الرفع مقتصرة على إدارة منصة ص." }, 403);
  }

  const isPublicAsset = PUBLIC_ASSET_FOLDERS.has(folderRaw);
  const maxBytes = isPublicAsset ? 10 * 1024 * 1024 : 100 * 1024 * 1024;
  if (file.size > maxBytes) {
    return jsonResponse(request, { ok: false, error: "حجم الملف يتجاوز الحد المسموح به." }, 413);
  }

  const safeName = sanitizeFileName(file.name);
  const rand = Math.random().toString(36).slice(2, 8);
  const partnerId = sanitizeSlug(formData.get("partnerId") || url.searchParams.get("partnerId") || "saad", "saad");
  const prefix = isPublicAsset ? `assets/${folderRaw}` : partnerId;
  const key = `${prefix}/${Date.now()}-${rand}-${safeName}`;
  const lower = safeName.toLowerCase();
  const format = lower.endsWith(".epub") ? "epub" : (lower.endsWith(".pdf") ? "pdf" : "asset");
  const contentType = file.type || guessContentType(safeName);

  await bucket.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType },
    customMetadata: { uploadedBy: user.email, partnerId, format }
  });

  const publicUrl = isPublicAsset ? `${url.origin}/files/${key}` : "";

  return jsonResponse(request, {
    ok: true,
    key,
    url: publicUrl,
    format,
    size: file.size,
    contentType
  });
}

async function handleDelete(request, env, url) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse(request, { ok: false, error: "حاوية SAAD_BUCKET غير مربوطة." }, 500);

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseUser(env, idToken);
  if (!user || !(await isAdminUser(env, user, idToken))) {
    return jsonResponse(request, { ok: false, error: "صلاحية الحذف مقتصرة على الإدارة." }, 403);
  }

  let key = url.searchParams.get("key") || "";
  if (!key && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    key = body.key || "";
  }
  key = String(key).trim().replace(/^\/+/, "");
  if (!key) return jsonResponse(request, { ok: false, error: "مفتاح الملف مطلوب." }, 400);

  await bucket.delete(key);
  return jsonResponse(request, { ok: true, deleted: key });
}

async function handlePublicAsset(request, env, pathname) {
  const bucket = getBucket(env);
  if (!bucket) return new Response("Storage not bound", { status: 500, headers: getCorsHeaders(request) });

  const key = safeDecode(pathname.replace(/^\/files\//, "")).replace(/^\/+/, "");
  if (!key || !key.startsWith("assets/") || key.includes("..")) {
    return jsonResponse(request, { ok: false, error: "الوصول المباشر لهذا الملف محمي." }, 403);
  }

  const obj = await bucket.get(key);
  if (!obj) return new Response("Not Found", { status: 404, headers: getCorsHeaders(request) });

  const headers = new Headers(getCorsHeaders(request));
  obj.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) headers.set("Content-Type", guessContentType(key));
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", obj.httpEtag);
  return new Response(obj.body, { status: 200, headers });
}

async function resolveBookForRead(env, rawBookId) {
  const cleanId = String(rawBookId || "").trim().replace(/^\/+/, "");
  if (!cleanId) return { book: null, r2Key: "" };

  let book = null;
  if (cleanId.includes("/")) {
    const matches = await queryByField(env, "books", "externalId", cleanId);
    book = matches[0] || null;
    if (!book) {
      const all = await fetchCollection(env, "books");
      book = all.find((b) => String(b.externalId || "").trim() === cleanId) || null;
    }
  } else {
    book = await fetchDoc(env, `books/${encodeURIComponent(cleanId)}`);
  }

  const r2Key = String(book?.externalId || (cleanId.includes("/") ? cleanId : "")).trim();
  return { book, r2Key };
}

async function handleProtectedRead(request, env, url) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse(request, { ok: false, error: "حاوية SAAD_BUCKET غير مربوطة." }, 500);

  const qsBookId = url.searchParams.get("bookId");
  const pathPart = safeDecode(url.pathname.replace(/^\/read\/?/, "").trim());
  const rawBookId = String(qsBookId || pathPart || "").trim();
  const wantsPreview = url.searchParams.get("preview") === "1";

  if (!rawBookId) return jsonResponse(request, { ok: false, error: "معرّف الكتاب مطلوب." }, 400);

  const [{ book, r2Key }, appSettings] = await Promise.all([
    resolveBookForRead(env, rawBookId),
    fetchDoc(env, "settings/app")
  ]);

  if (!book && !r2Key) {
    return jsonResponse(request, { ok: false, error: "الكتاب غير موجود." }, 404);
  }
  if (book && (book.trashed === true || book.published === false)) {
    return jsonResponse(request, { ok: false, error: "الكتاب غير منشور حالياً." }, 404);
  }
  if (!r2Key) {
    return jsonResponse(request, { ok: false, error: "لم يُرفع ملف رقمي لهذا الكتاب بعد." }, 404);
  }

  let authorized = Boolean(book?.freeRead === true || book?.isCurriculum === true);
  let previewLimit = 0;

  if (!authorized && book?.partnerId) {
    const partner = await fetchDoc(env, `partners/${encodeURIComponent(book.partnerId)}`);
    if (partner?.type === "curriculum") authorized = true;
  }

  if (!authorized) {
    const idToken = extractBearerToken(request);
    const user = await verifyFirebaseUser(env, idToken);

    if (user) {
      if (await isAdminUser(env, user, idToken)) {
        authorized = true;
      } else {
        const subs = await queryByField(env, "subscriptions", "email", user.email, idToken);
        authorized = subs.some((s) => {
          if (!isSubscriptionActive(s)) return false;
          if (s.scope === "all") return true;
          if (book?.partnerId && s.partnerId === book.partnerId) return true;
          if (book?.id && Array.isArray(s.ownedBookIds) && s.ownedBookIds.includes(book.id)) return true;
          return false;
        });
      }
    }

    // السماح بوضع المعاينة المجانية للكتب المدفوعة إذا كانت المعاينة مفعّلة
    if (!authorized && wantsPreview && book?.previewEnabled !== false) {
      const bookPct = Number(book?.previewPercent);
      const globalPct = Number(appSettings?.defaultPreviewPercent ?? 10);
      const effectivePct = Number.isFinite(bookPct) && bookPct > 0 ? bookPct : (Number.isFinite(globalPct) ? globalPct : 10);
      if (effectivePct > 0) {
        authorized = true;
        previewLimit = Math.min(35, Math.max(1, Math.round(effectivePct)));
      }
    }

    if (!authorized) {
      return jsonResponse(request, {
        ok: false,
        code: user ? "SUBSCRIPTION_REQUIRED" : "AUTH_REQUIRED",
        error: user ? "هذا الكتاب متاح لمشتركي ص Pro أو مشتركي المكتبة." : "يرجى تسجيل الدخول لقراءة هذا الكتاب."
      }, user ? 403 : 401);
    }
  }

  const obj = await bucket.get(r2Key);
  if (!obj) {
    return jsonResponse(request, { ok: false, error: "ملف الكتاب غير موجود في الخزنة.", key: r2Key }, 404);
  }

  const isEpub = r2Key.toLowerCase().endsWith(".epub");
  const headers = new Headers(getCorsHeaders(request));
  headers.set("Content-Type", isEpub ? "application/epub+zip" : "application/pdf");
  headers.set("Content-Disposition", "inline");
  headers.set("X-Book-Format", isEpub ? "epub" : "pdf");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "private, max-age=300");
  if (previewLimit > 0) headers.set("X-Preview-Percent", String(previewLimit));
  if (typeof obj.size === "number") headers.set("Content-Length", String(obj.size));

  return new Response(request.method === "HEAD" ? null : obj.body, { status: 200, headers });
}

/* ==========================================================================
   4. بوابة البودكاست العربي والعالمي (iTunes Search API + RSS Parser + Audio Proxy)
   ========================================================================== */

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'");
}

function stripHtmlTags(str) {
  return decodeXmlEntities(str)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractXmlTag(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i"));
    if (m && m[1]) return m[1].trim();
  }
  return "";
}

function extractXmlAttr(block, tagName, attrName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = block.match(new RegExp(`<${escaped}[^>]*\\s${attrName}=["']([^"']+)["'][^>]*\\/?>`, "i"));
  return m && m[1] ? decodeXmlEntities(m[1].trim()) : "";
}

function normalizeItunesPodcast(item) {
  return {
    id: String(item.collectionId || item.trackId || ""),
    title: item.collectionName || item.trackName || "",
    author: item.artistName || "",
    artwork: item.artworkUrl600 || item.artworkUrl100 || "",
    feedUrl: item.feedUrl || "",
    genres: Array.isArray(item.genres) ? item.genres.filter((g) => g !== "Podcasts") : [],
    trackCount: Number(item.trackCount) || 0,
    country: item.country || "",
    primaryGenre: item.primaryGenreName || ""
  };
}

async function handlePodcastSearch(request, url) {
  const q = String(url.searchParams.get("q") || "").trim();
  const scope = String(url.searchParams.get("scope") || "all").trim();
  const limit = Math.min(35, Math.max(5, Number(url.searchParams.get("limit")) || 24));
  if (!q) return jsonResponse(request, { ok: true, results: [] });

  const params = new URLSearchParams({
    media: "podcast",
    entity: "podcast",
    limit: String(limit),
    term: q
  });
  if (scope === "ar") params.set("country", "SA");

  const res = await fetch(`https://itunes.apple.com/search?${params.toString()}`, {
    headers: { "User-Agent": "SaadReaderApp/3.0" }
  });
  if (!res.ok) return jsonResponse(request, { ok: false, error: "تعذّر الوصول لدليل البودكاست." }, 502);
  const data = await res.json().catch(() => ({ results: [] }));
  const results = (data.results || [])
    .filter((x) => x.feedUrl)
    .map(normalizeItunesPodcast);

  return jsonResponse(request, { ok: true, results }, 200, { "Cache-Control": "public, max-age=1800" });
}

async function handlePodcastTop(request, url) {
  const category = String(url.searchParams.get("category") || "arabic").trim().toLowerCase();
  const map = new Map();

  try {
    if (category === "global") {
      const rssRes = await fetch("https://rss.applemarketingtools.com/api/v2/us/podcasts/top/20/podcasts.json");
      const rssData = rssRes.ok ? await rssRes.json().catch(() => null) : null;
      const ids = (rssData?.feed?.results || []).map((r) => r.id).filter(Boolean);
      if (ids.length) {
        const lookup = await fetch(`https://itunes.apple.com/lookup?id=${ids.join(",")}`);
        const lData = lookup.ok ? await lookup.json().catch(() => null) : null;
        (lData?.results || []).filter((x) => x.feedUrl).forEach((x) => {
          const norm = normalizeItunesPodcast(x);
          if (norm.id) map.set(norm.id, norm);
        });
      }
    } else {
      // جلب أشهر البودكاست العربي من قائمة المملكة ومصر + أشهر البرامج العربية المختارة
      const [saChart, egChart, curatedBatches] = await Promise.all([
        fetch("https://rss.applemarketingtools.com/api/v2/sa/podcasts/top/20/podcasts.json").then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch("https://rss.applemarketingtools.com/api/v2/eg/podcasts/top/15/podcasts.json").then((r) => r.ok ? r.json() : null).catch(() => null),
        Promise.all(CURATED_ARABIC_PODCAST_TERMS.slice(0, 8).map((term) =>
          fetch(`https://itunes.apple.com/search?media=podcast&entity=podcast&country=SA&limit=2&term=${encodeURIComponent(term)}`)
            .then((r) => r.ok ? r.json() : null)
            .catch(() => null)
        ))
      ]);

      const chartIds = Array.from(new Set([
        ...((saChart?.feed?.results || []).map((r) => r.id)),
        ...((egChart?.feed?.results || []).map((r) => r.id))
      ].filter(Boolean))).slice(0, 30);

      if (chartIds.length) {
        const lookup = await fetch(`https://itunes.apple.com/lookup?id=${chartIds.join(",")}&country=SA`).then((r) => r.ok ? r.json() : null).catch(() => null);
        (lookup?.results || []).filter((x) => x.feedUrl).forEach((x) => {
          const norm = normalizeItunesPodcast(x);
          if (norm.id) map.set(norm.id, norm);
        });
      }

      curatedBatches.forEach((batch) => {
        (batch?.results || []).filter((x) => x.feedUrl).forEach((x) => {
          const norm = normalizeItunesPodcast(x);
          if (norm.id && !map.has(norm.id)) map.set(norm.id, norm);
        });
      });
    }
  } catch {
    // إعادة ما تم تجميعه
  }

  return jsonResponse(request, { ok: true, results: Array.from(map.values()) }, 200, {
    "Cache-Control": "public, max-age=3600"
  });
}

async function handlePodcastFeed(request, url) {
  const feedUrl = String(url.searchParams.get("url") || "").trim();
  if (!/^https?:\/\//i.test(feedUrl)) {
    return jsonResponse(request, { ok: false, error: "رابط خلاصة البودكاست غير صالح." }, 400);
  }

  const res = await fetch(feedUrl, {
    headers: {
      "User-Agent": "SaadReaderApp/3.0 (+https://saad-app.pages.dev)",
      "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8"
    }
  });
  if (!res.ok) return jsonResponse(request, { ok: false, error: `تعذّر جلب حلقات البودكاست (${res.status})` }, 502);

  const xml = await res.text();
  const firstItemIdx = xml.search(/<item[\s>]/i);
  const channelHead = firstItemIdx > 0 ? xml.slice(0, firstItemIdx) : xml.slice(0, 8000);

  const title = stripHtmlTags(extractXmlTag(channelHead, ["title"]));
  const author = stripHtmlTags(extractXmlTag(channelHead, ["itunes:author", "author", "dc:creator"]));
  const description = stripHtmlTags(extractXmlTag(channelHead, ["description", "itunes:summary"])).slice(0, 500);
  const image = extractXmlAttr(channelHead, "itunes:image", "href") ||
    stripHtmlTags(extractXmlTag(extractXmlTag(channelHead, ["image"]), ["url"]));
  const language = stripHtmlTags(extractXmlTag(channelHead, ["language"]));

  const itemRegex = /<item[\s>][\s\S]*?<\/item>/gi;
  const episodes = [];
  let match;
  while ((match = itemRegex.exec(xml)) !== null && episodes.length < 60) {
    const itemXml = match[0];
    const audioUrl = extractXmlAttr(itemXml, "enclosure", "url") || extractXmlAttr(itemXml, "media:content", "url");
    if (!audioUrl) continue;

    const epTitle = stripHtmlTags(extractXmlTag(itemXml, ["title", "itunes:title"])) || `حلقة ${episodes.length + 1}`;
    const epGuid = stripHtmlTags(extractXmlTag(itemXml, ["guid"])) || audioUrl;
    const epDate = stripHtmlTags(extractXmlTag(itemXml, ["pubDate"]));
    const epDur = stripHtmlTags(extractXmlTag(itemXml, ["itunes:duration"]));
    const epDesc = stripHtmlTags(extractXmlTag(itemXml, ["itunes:summary", "description"])).slice(0, 320);
    const epImg = extractXmlAttr(itemXml, "itunes:image", "href") || image;

    episodes.push({
      id: epGuid,
      title: epTitle,
      audioUrl,
      pubDate: epDate,
      duration: epDur,
      description: epDesc,
      image: epImg
    });
  }

  return jsonResponse(request, {
    ok: true,
    podcast: { title, author, description, image, language, feedUrl },
    episodes
  }, 200, { "Cache-Control": "public, max-age=900" });
}

async function handlePodcastAudioProxy(request, url) {
  const audioUrl = String(url.searchParams.get("url") || "").trim();
  if (!/^https?:\/\//i.test(audioUrl)) {
    return jsonResponse(request, { ok: false, error: "رابط الصوت غير صالح." }, 400);
  }

  const fwdHeaders = { "User-Agent": "SaadReaderApp/3.0" };
  const range = request.headers.get("Range");
  if (range) fwdHeaders["Range"] = range;

  const upstream = await fetch(audioUrl, { headers: fwdHeaders, redirect: "follow" });
  if (!upstream.ok && upstream.status !== 206) {
    return jsonResponse(request, { ok: false, error: `تعذّر بث الحلقة (${upstream.status})` }, 502);
  }

  const headers = new Headers(getCorsHeaders(request));
  headers.set("Content-Type", upstream.headers.get("Content-Type") || "audio/mpeg");
  if (upstream.headers.get("Content-Length")) headers.set("Content-Length", upstream.headers.get("Content-Length"));
  if (upstream.headers.get("Content-Range")) headers.set("Content-Range", upstream.headers.get("Content-Range"));
  headers.set("Accept-Ranges", upstream.headers.get("Accept-Ranges") || "bytes");
  headers.set("Cache-Control", "public, max-age=3600");

  return new Response(upstream.body, { status: upstream.status, headers });
}

/* ==========================================================================
   5. الروابط الذكية للتطبيق (/go/...) + التحقق لأندرويد (assetlinks.json)
   ========================================================================== */

async function handleAssetLinks(request, env) {
  const appSettings = await fetchDoc(env, "settings/app");
  const pkg = String(appSettings?.androidPackageName || env.ANDROID_PACKAGE_NAME || DEFAULT_ANDROID_PACKAGE).trim();
  const rawFingerprints = String(appSettings?.androidSha256 || env.ANDROID_SHA256 || "")
    .split(/[\n,،\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const payload = [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: {
      namespace: "android_app",
      package_name: pkg,
      sha256_cert_fingerprints: rawFingerprints
    }
  }];

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600"
    }
  });
}

function renderSmartLandingHtml({
  appName,
  pageTitle,
  subtitle,
  description,
  imageUrl,
  badgeText,
  deepLinkUri,
  androidIntentUri,
  downloadUrl,
  telegramUrl,
  webPreviewUrl,
  brandColor,
  accentColor,
  policyHtml = ""
}) {
  const isPolicy = Boolean(policyHtml);
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(pageTitle)} | ${escapeHtml(appName)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escapeHtml(pageTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  ${imageUrl ? `<meta property="og:image" content="${escapeHtml(imageUrl)}">` : ""}
  <meta name="twitter:card" content="summary_large_image">
  <meta name="theme-color" content="${escapeHtml(brandColor)}">
  <link href="https://fonts.googleapis.com/css2?family=Aref+Ruqaa:wght@700&family=Readex+Pro:wght@400;600;700&display=swap" rel="stylesheet">
  <style>
    :root { --brand: ${escapeHtml(brandColor)}; --accent: ${escapeHtml(accentColor)}; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100dvh; font-family: "Readex Pro", system-ui, sans-serif;
      background: linear-gradient(155deg, #f5f2ed 0%, #eae4dc 100%); color: #161b22;
      display: flex; align-items: center; justify-content: center; padding: 20px; line-height: 1.7;
    }
    .card {
      width: 100%; max-width: ${isPolicy ? "760px" : "440px"};
      background: rgba(255, 254, 252, 0.90); backdrop-filter: blur(22px);
      border: 1px solid rgba(255,255,255,0.9); border-radius: 26px;
      box-shadow: 0 24px 60px -18px rgba(15,23,42,0.18);
      padding: ${isPolicy ? "28px 24px" : "30px 24px"}; text-align: ${isPolicy ? "right" : "center"};
    }
    .brand-mark {
      width: 58px; height: 58px; border-radius: 18px; margin: ${isPolicy ? "0 0 14px" : "0 auto 14px"};
      background: var(--brand); color: #fff; font-family: "Aref Ruqaa", serif;
      font-size: 2rem; display: flex; align-items: center; justify-content: center;
      box-shadow: 0 12px 26px -10px rgba(30,58,95,0.45);
    }
    .cover {
      width: 126px; height: 184px; object-fit: cover; border-radius: 14px;
      margin: 0 auto 16px; box-shadow: 0 16px 32px -12px rgba(15,23,42,0.34); display: block;
    }
    .badge {
      display: inline-block; padding: 4px 12px; border-radius: 999px;
      background: rgba(197,139,58,0.16); color: var(--accent); font-size: 0.78rem; font-weight: 700; margin-bottom: 10px;
    }
    h1 { margin: 0 0 8px; font-size: ${isPolicy ? "1.45rem" : "1.34rem"}; color: var(--brand); line-height: 1.35; }
    .sub { margin: 0 0 10px; font-size: 0.90rem; color: #525f70; font-weight: 600; }
    .desc { margin: 0 0 20px; font-size: 0.85rem; color: #525f70; }
    .policy-body { white-space: pre-wrap; font-size: 0.90rem; color: #263140; margin: 16px 0 22px; padding: 16px; background: rgba(255,255,255,0.68); border-radius: 16px; border: 1px solid rgba(30,58,95,0.10); }
    .actions { display: flex; flex-direction: column; gap: 10px; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 8px;
      padding: 13px 18px; border-radius: 14px; font-weight: 700; font-size: 0.92rem;
      text-decoration: none; border: 1px solid transparent; transition: transform 0.16s ease;
    }
    .btn:active { transform: scale(0.97); }
    .btn-primary { background: var(--brand); color: #fff; box-shadow: 0 10px 22px -10px rgba(30,58,95,0.5); }
    .btn-accent { background: var(--accent); color: #fff; }
    .btn-ghost { background: rgba(30,58,95,0.07); color: var(--brand); border-color: rgba(30,58,95,0.16); }
    .foot { margin-top: 18px; font-size: 0.76rem; color: #7c899b; text-align: center; }
  </style>
</head>
<body>
  <main class="card">
    ${imageUrl && !isPolicy
      ? `<img src="${escapeHtml(imageUrl)}" class="cover" alt="${escapeHtml(pageTitle)}">`
      : `<div class="brand-mark">${escapeHtml(appName.slice(0, 2))}</div>`}
    ${badgeText ? `<span class="badge">${escapeHtml(badgeText)}</span>` : ""}
    <h1>${escapeHtml(pageTitle)}</h1>
    ${subtitle ? `<p class="sub">${escapeHtml(subtitle)}</p>` : ""}
    ${policyHtml ? `<div class="policy-body">${policyHtml}</div>` : `<p class="desc">${escapeHtml(description)}</p>`}
    <div class="actions">
      ${!isPolicy ? `<a id="btn-open-app" href="${escapeHtml(androidIntentUri || deepLinkUri)}" class="btn btn-primary">فتح داخل تطبيق «${escapeHtml(appName)}»</a>` : ""}
      ${downloadUrl ? `<a href="${escapeHtml(downloadUrl)}" class="btn ${isPolicy ? "btn-primary" : "btn-accent"}">تحميل تطبيق «${escapeHtml(appName)}» (Android)</a>` : ""}
      ${telegramUrl ? `<a href="${escapeHtml(telegramUrl)}" target="_blank" rel="noopener" class="btn btn-ghost">قناة التطبيق الرسمية على تليجرام</a>` : ""}
      ${webPreviewUrl ? `<a href="${escapeHtml(webPreviewUrl)}" class="btn btn-ghost">فتح النسخة التجريبية على الويب</a>` : ""}
    </div>
    <p class="foot">منصة «${escapeHtml(appName)}» — قراءة رقمية محمية وبودكاست عربي وعالمي</p>
  </main>
  ${!isPolicy ? `
  <script>
    (function () {
      var ua = navigator.userAgent || "";
      if (/Android/i.test(ua)) {
        setTimeout(function () { window.location.href = ${JSON.stringify(deepLinkUri)}; }, 250);
      }
    })();
  </script>` : ""}
</body>
</html>`;
}

async function handleSmartLink(request, env, url) {
  const appSettings = (await fetchDoc(env, "settings/app")) || {};
  const appName = appSettings.appName || "ص";
  const brandColor = appSettings.theme?.brand || "#1e3a5f";
  const accentColor = appSettings.theme?.accent || "#c58b3a";
  const pkg = String(appSettings.androidPackageName || env.ANDROID_PACKAGE_NAME || DEFAULT_ANDROID_PACKAGE).trim();
  const downloadUrl = String(appSettings.appDownloadUrl || "").trim();
  const telegramUrl = String(appSettings.telegramUrl || appSettings.socialLinks?.telegram || "").trim();
  const webAppBase = String(appSettings.webAppUrl || "").trim().replace(/\/+$/, "");
  const appOnlyMode = appSettings.appOnlyMode === true;

  const parts = url.pathname.replace(/^\/go\/?/, "").split("/").filter(Boolean);
  const kind = (parts[0] || "app").toLowerCase();
  const targetId = safeDecode(parts.slice(1).join("/"));

  let pageTitle = `تطبيق «${appName}» للقراءة والبودكاست`;
  let subtitle = "مكتبتك الرقمية الآمنة وعالم البودكاست العربي والعالمي";
  let description = "اقرأ كتبك ورواياتك المفضلة واستمع لأشهر البودكاست العربي والعالمي في تطبيق واحد هادئ ومحمي.";
  let imageUrl = appSettings.iconUrl || appSettings.logoUrl || "";
  let badgeText = "تطبيق ص";
  let policyHtml = "";

  if (kind === "partners-policy" || kind === "policy") {
    pageTitle = `سياسة الشركاء والاستضافة في منصة «${appName}»`;
    subtitle = "حقوق دور النشر والمكتبات الرقمية وآلية الربط التلقائي";
    description = "اطّلع على شروط الاستضافة وحقوق الشركاء وآلية الربط التلقائي بمفتاح API مع منصة ص.";
    badgeText = "وثيقة الشركاء الرسمية";
    const rawPolicy = String(appSettings.partnersPolicy || "").trim() || DEFAULT_PARTNERS_POLICY;
    policyHtml = escapeHtml(rawPolicy);
  } else if (kind === "book" && targetId) {
    const book = await fetchDoc(env, `books/${encodeURIComponent(targetId)}`);
    if (book) {
      pageTitle = book.title || pageTitle;
      subtitle = book.authorName ? `تأليف: ${book.authorName}` : "";
      description = book.summary || description;
      if (book.coverUrl) imageUrl = book.coverUrl;
      badgeText = book.freeRead ? "قراءة مجانية على ص" : "متاح عبر تطبيق ص";
    }
  } else if (kind === "partner" && targetId) {
    const partner = await fetchDoc(env, `partners/${encodeURIComponent(targetId)}`);
    if (partner) {
      pageTitle = partner.name || pageTitle;
      subtitle = partner.isSaadOwned ? "مكتبة تابعة لمنصة ص" : "شريك رسمي على منصة ص";
      description = partner.bio || description;
      if (partner.logoUrl) imageUrl = partner.logoUrl;
      badgeText = "مكتبة شريكة";
    }
  } else if (kind === "author" && targetId) {
    pageTitle = targetId;
    subtitle = `أعمال المؤلف على منصة «${appName}»`;
    badgeText = "صفحة مؤلف";
    const authorDocs = await queryByField(env, "authors", "name", targetId);
    const author = authorDocs[0] || null;
    if (author) {
      if (author.bio) description = author.bio;
      if (author.photoUrl) imageUrl = author.photoUrl;
    }
  } else if (kind === "podcast" && targetId) {
    const pTitle = url.searchParams.get("title") || "";
    const pImg = url.searchParams.get("img") || "";
    badgeText = "بودكاست على ص";
    if (pTitle) {
      pageTitle = pTitle;
      if (pImg) imageUrl = pImg;
    } else if (/^\d+$/.test(targetId)) {
      const lRes = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(targetId)}`).then((r) => r.ok ? r.json() : null).catch(() => null);
      const pod = lRes?.results?.[0];
      if (pod) {
        pageTitle = pod.collectionName || pageTitle;
        subtitle = pod.artistName || "";
        imageUrl = pod.artworkUrl600 || pod.artworkUrl100 || imageUrl;
      }
    }
  }

  const deepLinkUri = `saad://open?type=${encodeURIComponent(kind)}&id=${encodeURIComponent(targetId)}`;
  const fallbackEncoded = encodeURIComponent(downloadUrl || telegramUrl || url.href);
  const androidIntentUri = `intent://open?type=${encodeURIComponent(kind)}&id=${encodeURIComponent(targetId)}#Intent;scheme=saad;package=${pkg};S.browser_fallback_url=${fallbackEncoded};end`;
  const webPreviewUrl = (!appOnlyMode && webAppBase && kind !== "partners-policy")
    ? `${webAppBase}/?openType=${encodeURIComponent(kind)}&openId=${encodeURIComponent(targetId)}`
    : "";

  return htmlResponse(renderSmartLandingHtml({
    appName,
    pageTitle,
    subtitle,
    description,
    imageUrl,
    badgeText,
    deepLinkUri,
    androidIntentUri,
    downloadUrl,
    telegramUrl,
    webPreviewUrl,
    brandColor,
    accentColor,
    policyHtml
  }));
}

/* ==========================================================================
   6. نقطة الدخول الرئيسية للـ Worker
   ========================================================================== */

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (pathname === "/" || pathname === "/health") {
        const bucket = getBucket(env);
        return jsonResponse(request, {
          ok: true,
          service: "saad-bridge",
          version: "3.0",
          r2Bound: Boolean(bucket),
          r2Connected: Boolean(bucket),
          podcastGateway: true,
          smartLinks: true,
          timestamp: new Date().toISOString()
        });
      }

      if (pathname === "/.well-known/assetlinks.json" && request.method === "GET") {
        return handleAssetLinks(request, env);
      }

      if ((pathname === "/go" || pathname.startsWith("/go/")) && request.method === "GET") {
        return handleSmartLink(request, env, url);
      }

      if (pathname === "/podcast/top" && request.method === "GET") {
        return handlePodcastTop(request, url);
      }

      if (pathname === "/podcast/search" && request.method === "GET") {
        return handlePodcastSearch(request, url);
      }

      if (pathname === "/podcast/feed" && request.method === "GET") {
        return handlePodcastFeed(request, url);
      }

      if (pathname === "/podcast/audio" && (request.method === "GET" || request.method === "HEAD")) {
        return handlePodcastAudioProxy(request, url);
      }

      if (pathname === "/upload" && request.method === "POST") {
        return handleUpload(request, env, url);
      }

      if (pathname === "/delete" && (request.method === "DELETE" || request.method === "POST")) {
        return handleDelete(request, env, url);
      }

      if (pathname.startsWith("/files/") && request.method === "GET") {
        return handlePublicAsset(request, env, pathname);
      }

      if ((pathname === "/read" || pathname.startsWith("/read/")) && (request.method === "GET" || request.method === "HEAD")) {
        return handleProtectedRead(request, env, url);
      }

      return jsonResponse(request, { ok: false, error: "المسار غير موجود." }, 404);
    } catch (err) {
      return jsonResponse(request, { ok: false, error: err?.message || "خطأ داخلي في الجسر السحابي." }, 500);
    }
  }
};
