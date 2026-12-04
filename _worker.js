/* ==========================================================================
   الجسر السحابي لمنصة «ص» (saad-bridge) — Cloudflare Pages (_worker.js)
   - يستضيف ويبث ملفات الكتب (PDF / EPUB) من حاوية Cloudflare R2 المغلقة (SAAD_BUCKET)
   - يقبل الرفع المباشر (POST /upload) والحذف (DELETE /delete) من لوحة تحكم «ص» حصراً
   - يتحقق من توقيع Firebase وهوية المشتركين وقواعد الصلاحيات قبل بث أي صفحة (GET /read)
   ========================================================================== */

const FIREBASE_PROJECT_ID = "saad-app01";
const FIREBASE_API_KEY = "AIzaSyDb6xRfUCCyU5fsV-_uKrZF6Xnxsaw7dSg";
const PRIMARY_FOUNDER = "rawialshamal@gmail.com";

const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const IDENTITY_LOOKUP_URL = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Filename",
  "Access-Control-Expose-Headers": "X-Book-Format, Content-Length, Content-Type",
  "Access-Control-Max-Age": "86400"
};

/* ==========================================================================
   1. أدوات مساعدة للاستجابات وفك تنسيق Firestore REST
   ========================================================================== */

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS
    }
  });
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function sanitizeSegment(val, fallback = "general") {
  const clean = String(val || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 64);
  return clean || fallback;
}

function isSafeR2Key(key) {
  if (!key || typeof key !== "string") return false;
  if (key.startsWith("/") || key.includes("..") || key.includes("\\")) return false;
  return key.length <= 256;
}

function unwrapFirestoreValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) {
    const arr = v.arrayValue?.values || [];
    return arr.map(unwrapFirestoreValue);
  }
  if ("mapValue" in v) {
    const out = {};
    const fields = v.mapValue?.fields || {};
    for (const [k, val] of Object.entries(fields)) {
      out[k] = unwrapFirestoreValue(val);
    }
    return out;
  }
  return null;
}

function unwrapFirestoreDoc(docObj) {
  if (!docObj || !docObj.fields) return null;
  const out = {};
  if (docObj.name) {
    const parts = docObj.name.split("/");
    out.id = parts[parts.length - 1];
  }
  for (const [k, v] of Object.entries(docObj.fields)) {
    out[k] = unwrapFirestoreValue(v);
  }
  return out;
}

function toMs(val) {
  if (!val) return 0;
  if (typeof val === "number") return val;
  const parsed = Date.parse(val);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/* ==========================================================================
   2. التحقق من توقيع Firebase وصلاحيات الإدارة والاشتراكات
   ========================================================================== */

function extractBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function verifyFirebaseUser(idToken) {
  if (!idToken) return null;
  try {
    const res = await fetch(IDENTITY_LOOKUP_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    });
    if (!res.ok) return null;
    const data = await res.json();
    const u = data?.users?.[0];
    if (!u || u.disabled) return null;
    return {
      uid: u.localId || "",
      email: normalizeEmail(u.email),
      idToken
    };
  } catch {
    return null;
  }
}

async function checkIsAdmin(user) {
  if (!user || !user.email) return false;
  if (user.email === PRIMARY_FOUNDER) return true;

  // التحقق من قائمة الحسابات الإدارية الاحتياطية في settings/access
  try {
    const res = await fetch(`${FIRESTORE_BASE}/settings/access`, {
      headers: { Authorization: `Bearer ${user.idToken}` }
    });
    if (!res.ok) return false;
    const data = unwrapFirestoreDoc(await res.json());
    const list = Array.isArray(data?.backupAdmins) ? data.backupAdmins.map(normalizeEmail) : [];
    return list.includes(user.email);
  } catch {
    return false;
  }
}

async function fetchBookRecord(bookIdOrKey) {
  // 1. محاولة الجلب المباشر بمعرّف مستند الكتاب إذا لم يحتوِ على شرطة مائلة
  if (bookIdOrKey && !bookIdOrKey.includes("/")) {
    try {
      const direct = await fetch(`${FIRESTORE_BASE}/books/${encodeURIComponent(bookIdOrKey)}`);
      if (direct.ok) {
        const parsed = unwrapFirestoreDoc(await direct.json());
        if (parsed) return parsed;
      }
    } catch { /* نتابع بالبحث عبر externalId */ }
  }

  // 2. البحث في مجموعة books عبر الحقل externalId (مسار الملف داخل R2)
  try {
    const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "books" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "externalId" },
              op: "EQUAL",
              value: { stringValue: bookIdOrKey }
            }
          },
          limit: 1
        }
      })
    });
    if (!res.ok) return null;
    const rows = await res.json();
    const firstDoc = Array.isArray(rows) ? rows.find((r) => r.document)?.document : null;
    return firstDoc ? unwrapFirestoreDoc(firstDoc) : null;
  } catch {
    return null;
  }
}

async function fetchPartnerRecord(partnerId) {
  if (!partnerId || partnerId.includes("/")) return null;
  try {
    const res = await fetch(`${FIRESTORE_BASE}/partners/${encodeURIComponent(partnerId)}`);
    if (!res.ok) return null;
    return unwrapFirestoreDoc(await res.json());
  } catch {
    return null;
  }
}

async function userHasActiveSubscription(user, book) {
  if (!user || !user.email) return false;
  const now = Date.now();

  try {
    const res = await fetch(`${FIRESTORE_BASE}:runQuery`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${user.idToken}`
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "subscriptions" }],
          where: {
            fieldFilter: {
              field: { fieldPath: "email" },
              op: "EQUAL",
              value: { stringValue: user.email }
            }
          }
        }
      })
    });

    if (!res.ok) return false;
    const rows = await res.json();
    if (!Array.isArray(rows)) return false;

    for (const row of rows) {
      const s = row?.document ? unwrapFirestoreDoc(row.document) : null;
      if (!s || s.active === false) continue;

      const validTime = s.lifetime === true || toMs(s.expiresAt) > now;
      if (validTime && s.scope === "all") return true;
      if (validTime && book.partnerId && s.partnerId === book.partnerId) return true;
      if (Array.isArray(s.ownedBookIds) && book.id && s.ownedBookIds.includes(book.id)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/* ==========================================================================
   3. معالجات المسارات (/health، /upload، /delete، /read)
   ========================================================================== */

async function handleUpload(request, env) {
  if (!env.SAAD_BUCKET) {
    return jsonResponse({ error: "لم يتم ربط حاوية R2 (المتغير SAAD_BUCKET غير موجود في إعدادات Pages)." }, 500);
  }

  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);
  if (!user) return jsonResponse({ error: "يرجى تسجيل الدخول بحساب Google الإداري أولاً." }, 401);

  const isAdmin = await checkIsAdmin(user);
  if (!isAdmin) return jsonResponse({ error: "صلاحية غير مصرح بها — الرفع محصور بإدارة منصة ص." }, 403);

  const url = new URL(request.url);
  const contentTypeHeader = (request.headers.get("Content-Type") || "").toLowerCase();

  let fileBody = null;
  let fileName = "";
  let fileType = "";
  let fileSize = 0;
  let partnerId = sanitizeSegment(url.searchParams.get("partnerId"), "saad");

  if (contentTypeHeader.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") {
      return jsonResponse({ error: "لم يُرفق أي ملف كتاب في الطلب." }, 400);
    }
    partnerId = sanitizeSegment(form.get("partnerId") || partnerId, "saad");
    fileName = String(file.name || "book.pdf");
    fileType = String(file.type || "").toLowerCase();
    fileSize = Number(file.size) || 0;
    fileBody = file.stream();
  } else {
    fileName = decodeURIComponent(url.searchParams.get("filename") || request.headers.get("X-Filename") || "book.pdf");
    fileType = contentTypeHeader;
    const buf = await request.arrayBuffer();
    fileSize = buf.byteLength;
    fileBody = buf;
  }

  if (!fileSize || fileSize <= 0) {
    return jsonResponse({ error: "الملف المرفق فارغ." }, 400);
  }

  const lowerName = fileName.toLowerCase();
  const isEpub = lowerName.endsWith(".epub") || fileType.includes("epub");
  const isPdf = lowerName.endsWith(".pdf") || fileType.includes("pdf");

  if (!isEpub && !isPdf) {
    return jsonResponse({ error: "الصيغة غير مدعومة — يُسمح فقط بملفات PDF أو EPUB." }, 400);
  }

  const format = isEpub ? "epub" : "pdf";
  const mime = isEpub ? "application/epub+zip" : "application/pdf";
  const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  const objectKey = `${partnerId}/${Date.now().toString(36)}_${rand}.${format}`;

  await env.SAAD_BUCKET.put(objectKey, fileBody, {
    httpMetadata: { contentType: mime },
    customMetadata: {
      format,
      partnerId,
      uploadedBy: user.email,
      uploadedAt: new Date().toISOString()
    }
  });

  return jsonResponse({
    ok: true,
    key: objectKey,
    format,
    size: fileSize
  }, 200);
}

async function handleDelete(request, env) {
  if (!env.SAAD_BUCKET) {
    return jsonResponse({ error: "لم يتم ربط حاوية R2 (SAAD_BUCKET)." }, 500);
  }

  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);
  if (!user) return jsonResponse({ error: "يرجى تسجيل الدخول أولاً." }, 401);

  const isAdmin = await checkIsAdmin(user);
  if (!isAdmin) return jsonResponse({ error: "الحذف محصور بإدارة منصة ص." }, 403);

  const url = new URL(request.url);
  let key = url.searchParams.get("key") || "";
  if (!key && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    key = body.key || "";
  }

  if (!isSafeR2Key(key)) {
    return jsonResponse({ error: "معرّف الملف غير صالح." }, 400);
  }

  await env.SAAD_BUCKET.delete(key);
  return jsonResponse({ ok: true, deleted: key }, 200);
}

async function handleRead(request, env) {
  if (!env.SAAD_BUCKET) {
    return jsonResponse({ error: "حاوية الملفات SAAD_BUCKET غير مربوطة بالجسر بعد." }, 500);
  }

  const url = new URL(request.url);
  const bookIdParam = (url.searchParams.get("bookId") || url.searchParams.get("key") || "").trim();
  if (!bookIdParam) {
    return jsonResponse({ error: "معرّف الكتاب مفقود." }, 400);
  }

  const token = extractBearerToken(request);
  const user = token ? await verifyFirebaseUser(token) : null;
  const isAdmin = user ? await checkIsAdmin(user) : false;

  const book = await fetchBookRecord(bookIdParam);
  let r2Key = book?.externalId || bookIdParam;
  let isPublicFree = false;

  if (!isAdmin) {
    if (!book || book.trashed === true || book.published === false) {
      return jsonResponse({ error: "الكتاب غير متاح حالياً." }, 404);
    }

    const partner = book.partnerId ? await fetchPartnerRecord(book.partnerId) : null;
    if (partner?.status === "suspended") {
      return jsonResponse({ error: "المكتبة متوقفة مؤقتاً." }, 403);
    }

    const isCurriculum = book.isCurriculum === true || partner?.type === "curriculum";
    isPublicFree = book.freeRead === true || isCurriculum;

    if (!isPublicFree) {
      if (!user) {
        return jsonResponse({ error: "يرجى تسجيل الدخول في تطبيق ص للوصول إلى هذا الكتاب." }, 401);
      }
      const allowed = await userHasActiveSubscription(user, book);
      if (!allowed) {
        return jsonResponse({ error: "لا يوجد اشتراك نشط يتيح قراءة هذا الكتاب." }, 403);
      }
    }
  }

  if (!isSafeR2Key(r2Key)) {
    return jsonResponse({ error: "مسار الملف غير صالح." }, 400);
  }

  const object = await env.SAAD_BUCKET.get(r2Key);
  if (!object) {
    return jsonResponse({ error: "ملف الكتاب غير موجود في المخزن السحابي." }, 404);
  }

  const format =
    object.customMetadata?.format ||
    book?.format ||
    (r2Key.toLowerCase().endsWith(".epub") ? "epub" : "pdf");
  const contentType =
    object.httpMetadata?.contentType ||
    (format === "epub" ? "application/epub+zip" : "application/pdf");

  const headers = new Headers(CORS_HEADERS);
  headers.set("Content-Type", contentType);
  headers.set("X-Book-Format", format);
  headers.set("Content-Disposition", "inline");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", isPublicFree ? "public, max-age=3600" : "private, no-store");
  if (typeof object.size === "number") {
    headers.set("Content-Length", String(object.size));
  }

  return new Response(request.method === "HEAD" ? null : object.body, {
    status: 200,
    headers
  });
}

/* ==========================================================================
   4. نقطة الدخول الرئيسية لـ Cloudflare Pages (_worker.js)
   ========================================================================== */

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/" || path === "/health") {
        return jsonResponse({
          ok: true,
          service: "saad-bridge",
          project: FIREBASE_PROJECT_ID,
          r2Bound: Boolean(env.SAAD_BUCKET),
          timestamp: new Date().toISOString()
        });
      }

      if (path === "/upload" && request.method === "POST") {
        return await handleUpload(request, env);
      }

      if (path === "/delete" && (request.method === "DELETE" || request.method === "POST")) {
        return await handleDelete(request, env);
      }

      if (path === "/read" && (request.method === "GET" || request.method === "HEAD")) {
        return await handleRead(request, env);
      }

      return jsonResponse({ error: "المسار غير موجود." }, 404);
    } catch (err) {
      return jsonResponse({ error: err?.message || "حدث خطأ غير متوقع في الجسر السحابي." }, 500);
    }
  }
};
