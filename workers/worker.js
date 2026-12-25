/**
 * 配信者向けポートフォリオ D1 バックエンドAPI
 * バインディング名: DB (Cloudflare D1)
 */

// 19テーブルの定義
const ALL_TABLES = [
  "profile", "guideline", "event", "gallery", "linkList",
  "movieCategory", "movieTag", "movieList", "movie", "notice",
  "scheduleTag", "schedule", "shopTag", "shop", "section",
  "themeConfig", "visual", "whitelist", "githubPAT"
];

// 単一レコード（id=1固定）テーブル
const SINGLETON_TABLES = ["profile", "guideline", "themeConfig", "githubPAT"];

// 機密テーブル（読み込みにも認可が必要）
const PROTECTED_TABLES = ["whitelist", "githubPAT"];

// 各ロールごとの書き込み許可テーブルマッピング
const ROLE_WRITE_PERMISSIONS = {
  owner: [
    "profile", "guideline", "event", "gallery", "linkList",
    "movieCategory", "movieTag", "movieList", "movie", "notice",
    "scheduleTag", "schedule", "shopTag", "shop", "section",
    "themeConfig", "visual", "whitelist", "githubPAT"
  ],
  admin: [
    "profile", "guideline", "event", "gallery", "linkList",
    "movieCategory", "movieTag", "movieList", "movie", "notice",
    "scheduleTag", "schedule", "shopTag", "shop", "section",
    "themeConfig", "visual", "whitelist"
  ],
  editor: [
    "event", "notice", "scheduleTag", "schedule", "gallery",
    "movieCategory", "movieTag", "movieList", "movie",
    "shopTag", "shop", "linkList"
  ],
  writer: [
    "event", "notice", "scheduleTag", "schedule"
  ]
};

// レスポンスヘルパー
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-user-email",
  "Access-Control-Max-Age": "86400",
};

const jsonResponse = (data, status = 200, extraHeaders = {}) => {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8", ...extraHeaders }
  });
};

// ============================================================
// TikTok oEmbed + SSRメタデータ サムネイル解決ヘルパー
// ============================================================
const TIKTOK_THUMB_DEFAULT_TTL = 60 * 60 * 3; // 3時間 (10800秒)
const TIKTOK_FETCH_TIMEOUT_MS = 8000;
const TIKTOK_APP_UA = "ElisaOfficialApp/1.0 (+https://elisafoster.pages.dev/)";

const decodeHtmlEntities = (str) => {
  if (!str) return "";
  return String(str)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
};

const extractTikTokMetadataFromHtml = (html) => {
  if (!html || typeof html !== "string") return null;

  // 1. __UNIVERSAL_DATA_FOR_REHYDRATION__ (TikTok公開SSRデータ) から抽出
  const universalMatch = html.match(
    /<script\s+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i
  );
  if (universalMatch && universalMatch[1]) {
    try {
      const parsed = JSON.parse(universalMatch[1]);
      const itemStruct = parsed?.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
      if (itemStruct) {
        const thumbUrl =
          itemStruct.video?.cover ||
          itemStruct.video?.originCover ||
          itemStruct.video?.dynamicCover ||
          itemStruct.imagePost?.cover?.imageURL?.urlList?.[0] ||
          itemStruct.imagePost?.images?.[0]?.imageURL?.urlList?.[0] ||
          null;
        if (thumbUrl) {
          return {
            thumbnail_url: thumbUrl,
            title: itemStruct.desc || "",
            author_name: itemStruct.author?.nickname || itemStruct.author?.uniqueId || "",
            video_id: itemStruct.id || null,
          };
        }
      }
    } catch {}
  }

  // 2. フォールバック: OGP (og:image) メタタグから抽出
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  if (ogMatch && ogMatch[1]) {
    return {
      thumbnail_url: decodeHtmlEntities(ogMatch[1]),
      title: "",
      author_name: "",
      video_id: null,
    };
  }

  return null;
};

const isAllowedTikTokHost = (hostname) => {
  const host = String(hostname || "").toLowerCase();
  return host === "tiktok.com" || host.endsWith(".tiktok.com");
};

const needsTikTokRedirectResolution = (parsedUrl) => {
  const host = parsedUrl.hostname.toLowerCase();
  const path = parsedUrl.pathname;
  if (host === "vt.tiktok.com" || host === "vm.tiktok.com" || host === "m.tiktok.com") {
    return true;
  }
  if (/^\/t\/[^/]+/i.test(path) || /^\/v\/\d+/i.test(path)) {
    return true;
  }
  return !/^\/@[^/]+\/(video|photo)\/\d+/i.test(path);
};

const normalizeTikTokUrl = (rawUrl) => {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(parsed.protocol) || !isAllowedTikTokHost(parsed.hostname)) {
    return null;
  }

  const standardMatch = parsed.pathname.match(/^\/(@[^/]+)\/(video|photo)\/(\d+)/i);
  if (standardMatch) {
    const [, userHandle, contentType, videoId] = standardMatch;
    return {
      canonicalUrl: `https://www.tiktok.com/${userHandle}/${contentType.toLowerCase()}/${videoId}`,
      videoId,
    };
  }

  return {
    canonicalUrl: `https://www.tiktok.com${parsed.pathname.replace(/\/+$/, "")}`,
    videoId: parsed.pathname.match(/\/(\d{15,22})/)?.[1] || null,
  };
};

const computeSafeTikTokCacheTtl = (thumbnailUrl, maxTtlSeconds) => {
  try {
    const u = new URL(thumbnailUrl);
    const expiresEpoch = Number(u.searchParams.get("x-expires"));
    if (Number.isFinite(expiresEpoch) && expiresEpoch > 0) {
      const nowEpoch = Math.floor(Date.now() / 1000);
      const remaining = expiresEpoch - nowEpoch - 300; // 期限5分前に失効
      if (remaining > 60) {
        return Math.min(maxTtlSeconds, remaining);
      }
      return 60;
    }
  } catch {}
  return maxTtlSeconds;
};

const fetchWithTimeout = async (target, options = {}, timeoutMs = TIKTOK_FETCH_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(target, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const notFoundResponse = () => {
  return new Response(JSON.stringify({ error: "Not Found" }), {
    status: 404,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
};

const forbiddenResponse = (message = "権限がありません (Forbidden)") => {
  return new Response(JSON.stringify({ error: message }), {
    status: 403,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
};

// メールアドレスのマスク化ヘルパー (例: elisafoster867@gmail.com -> e***7@gmail.com)
const maskEmail = (email) => {
  if (!email || typeof email !== "string") return "";
  const atIdx = email.indexOf("@");
  if (atIdx === -1) {
    return email.length <= 2 ? "**" : email[0] + "***" + email.slice(-1);
  }
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx);
  if (local.length <= 2) {
    return local[0] + "***" + domain;
  }
  return local[0] + "***" + local.slice(-1) + domain;
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const pathParts = url.pathname.split("/").filter(Boolean); // e.g. ["api", "tables", "profile"]

    // ユーザー認可チェック関数 (リクエスト内キャッシュ付き)
    let cachedAuthUser = undefined;
    const isAuthorized = async () => {
      if (cachedAuthUser !== undefined) return cachedAuthUser;
      const email = request.headers.get("x-user-email") || 
                    url.searchParams.get("mail") ||
                    url.searchParams.get("email") ||
                    (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!email) {
        cachedAuthUser = null;
        return false;
      }

      const user = await env.DB.prepare(
        "SELECT id, name, mail, role FROM whitelist WHERE mail = ?"
      ).bind(email).first();

      cachedAuthUser = user || null;
      return cachedAuthUser;
    };

    // ============================================================
    // 0. 認証チェック (/api/auth/check)
    // ============================================================
    if (pathParts[0] === "api" && pathParts[1] === "auth" && pathParts[2] === "check") {
      const user = await isAuthorized();
      if (!user) {
        return notFoundResponse(); // 未登録は404
      }
      return jsonResponse({ authorized: true, user });
    }

    // ============================================================
    // 0-1. TikTok サムネイル/リダイレクト解決プロキシ (/api/tiktok/thumb)
    //      - 短縮URL (vt.tiktok.com / vm.tiktok.com 等) を標準URLに正規化
    //      - 公式 oEmbed API から thumbnail_url を取得
    //      - Cache API (3時間 / x-expires連動) でエッジキャッシュ
    // ============================================================
    if (pathParts[0] === "api" && pathParts[1] === "tiktok" && pathParts[2] === "thumb") {
      if (request.method !== "GET") {
        return jsonResponse({ success: false, thumbnail_url: null, error: "Method Not Allowed" }, 405);
      }

      const rawInputUrl = (url.searchParams.get("url") || "").trim();
      const bypassCache = url.searchParams.get("refresh") === "1";

      if (!rawInputUrl) {
        return jsonResponse({ success: false, thumbnail_url: null, error: "url is required" }, 400);
      }

      let parsedInput;
      try {
        parsedInput = new URL(rawInputUrl);
      } catch {
        return jsonResponse({ success: false, thumbnail_url: null, error: "Invalid URL format" }, 400);
      }

      if (!["http:", "https:"].includes(parsedInput.protocol) || !isAllowedTikTokHost(parsedInput.hostname)) {
        return jsonResponse({ success: false, thumbnail_url: null, error: "Only TikTok URLs are supported" }, 400);
      }

      // 1. Cache API 確認
      const cache = typeof caches !== "undefined" ? caches.default : null;
      const cacheKeyUrl = new URL(`${url.origin}/api/tiktok/thumb`);
      cacheKeyUrl.searchParams.set("url", rawInputUrl);
      const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

      if (cache && !bypassCache) {
        try {
          const cachedResp = await cache.match(cacheKey);
          if (cachedResp) {
            const hitResp = new Response(cachedResp.body, cachedResp);
            hitResp.headers.set("X-Cache-Status", "HIT");
            return hitResp;
          }
        } catch (cacheReadErr) {}
      }

      try {
        // 2. 短縮URL・モバイルURLのリダイレクト先を解決
        let resolvedUrl = rawInputUrl;
        if (needsTikTokRedirectResolution(parsedInput)) {
          const redirectResp = await fetchWithTimeout(rawInputUrl, {
            method: "GET",
            redirect: "follow",
            headers: { "User-Agent": TIKTOK_APP_UA },
          });
          await redirectResp.body?.cancel();
          if (redirectResp.url) {
            resolvedUrl = redirectResp.url;
          }
        }

        // 3. 標準URL (https://www.tiktok.com/@ユーザー名/video/動画ID) へ正規化
        const normalized = normalizeTikTokUrl(resolvedUrl);
        if (!normalized) {
          return jsonResponse(
            { success: false, thumbnail_url: null, error: "Could not resolve a valid TikTok video URL" },
            400,
            { "Cache-Control": "no-store" }
          );
        }

        // 4. TikTok 公式 oEmbed API 呼び出し
        let thumbnailUrl = null;
        let title = "";
        let authorName = "";
        let videoId = normalized.videoId;
        let oembedNotFound = false;

        try {
          const oembedEndpoint = `https://www.tiktok.com/oembed?url=${encodeURIComponent(normalized.canonicalUrl)}`;
          const oembedResp = await fetchWithTimeout(oembedEndpoint, {
            method: "GET",
            headers: {
              "User-Agent": TIKTOK_APP_UA,
              "Accept": "application/json",
            },
          });

          if (oembedResp.ok) {
            const data = await oembedResp.json().catch(() => null);
            if (data) {
              if (data.thumbnail_url) thumbnailUrl = data.thumbnail_url;
              if (data.title) title = data.title;
              if (data.author_name) authorName = data.author_name;
              if (data.embed_product_id && !videoId) videoId = String(data.embed_product_id);
            }
          } else if (oembedResp.status === 400 || oembedResp.status === 404) {
            oembedNotFound = true;
          }
        } catch {}

        // 5. oEmbed から thumbnail_url が返らなかった場合、標準URLの公開SSRメタデータから補完取得
        if (!thumbnailUrl) {
          try {
            const pageResp = await fetchWithTimeout(normalized.canonicalUrl, {
              method: "GET",
              redirect: "follow",
              headers: {
                "User-Agent": TIKTOK_APP_UA,
                "Accept": "text/html,application/xhtml+xml",
                "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
              },
            });
            if (pageResp.ok) {
              const html = await pageResp.text();
              const meta = extractTikTokMetadataFromHtml(html);
              if (meta && meta.thumbnail_url) {
                thumbnailUrl = meta.thumbnail_url;
                if (!title && meta.title) title = meta.title;
                if (!authorName && meta.author_name) authorName = meta.author_name;
                if (!videoId && meta.video_id) videoId = String(meta.video_id);
              }
            } else if (pageResp.status === 404) {
              oembedNotFound = true;
            }
          } catch {}
        }

        if (!thumbnailUrl) {
          return jsonResponse(
            {
              success: false,
              thumbnail_url: null,
              canonical_url: normalized.canonicalUrl,
              finalUrl: normalized.canonicalUrl,
              video_id: videoId,
              error: oembedNotFound ? "Video not found or private" : "thumbnail_url not available",
            },
            404,
            { "Cache-Control": "no-store" }
          );
        }

        // 6. 安全なTTLを算出して Cache API へ保存
        const configuredTtl = Number(env?.TIKTOK_THUMB_CACHE_TTL) || TIKTOK_THUMB_DEFAULT_TTL;
        const ttlSeconds = computeSafeTikTokCacheTtl(thumbnailUrl, configuredTtl);

        const response = jsonResponse(
          {
            success: true,
            thumbnail_url: thumbnailUrl,
            title,
            author_name: authorName,
            canonical_url: normalized.canonicalUrl,
            finalUrl: normalized.canonicalUrl,
            video_id: videoId,
            cached_ttl_seconds: ttlSeconds,
          },
          200,
          {
            "Cache-Control": `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`,
            "X-Cache-Status": "MISS",
          }
        );

        if (cache && ctx && typeof ctx.waitUntil === "function") {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }
        return response;
      } catch (err) {
        const isTimeout = err?.name === "AbortError";
        return jsonResponse(
          {
            success: false,
            thumbnail_url: null,
            error: isTimeout ? "Request to TikTok timed out" : err.message,
          },
          isTimeout ? 504 : 502,
          { "Cache-Control": "no-store" }
        );
      }
    }

    // ============================================================
    // 0-2. GitHub アセット管理プロキシ (/api/github/contents & /api/github/raw)
    // ============================================================
    if (pathParts[0] === "api" && pathParts[1] === "github") {
      const sub = pathParts[2]; // "contents" or "raw"
      const targetPath = url.searchParams.get("path");
      if (!targetPath) {
        return jsonResponse({ error: "path is required" }, 400);
      }

      // githubPAT 取得 (D1から直接取得)
      let patRecord = null;
      try {
        patRecord = await env.DB.prepare("SELECT * FROM githubPAT WHERE id = 1").first();
      } catch (e) {}

      const pat = patRecord?.github_pat;
      const owner = patRecord?.github_repo_owner || "elisafoster";
      const repo = patRecord?.github_repo_name || "elisafoster";

      if (sub === "contents") {
        if (method === "GET") {
          try {
            const ghUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${targetPath}`;
            const ghResp = await fetch(ghUrl, {
              headers: {
                "User-Agent": "ElisaOfficialApp/1.0",
                "Accept": "application/vnd.github.v3+json",
                ...(pat ? { "Authorization": `token ${pat}` } : {})
              }
            });

            if (ghResp.ok) {
              const data = await ghResp.json();
              return jsonResponse({ success: true, files: Array.isArray(data) ? data : [data], owner, repo });
            } else {
              const errData = await ghResp.json().catch(() => ({}));
              return jsonResponse({ success: false, error: errData.message || `GitHub error (${ghResp.status})`, files: [] }, ghResp.status);
            }
          } catch (err) {
            return jsonResponse({ success: false, error: err.message, files: [] }, 500);
          }
        } else if (method === "DELETE") {
          const sha = url.searchParams.get("sha");
          if (!sha) {
            return jsonResponse({ error: "sha is required for delete" }, 400);
          }
          if (!pat) {
            return jsonResponse({ error: "GitHub PAT is not configured" }, 400);
          }
          const fileName = targetPath.split("/").pop() || "";
          if (fileName.startsWith(".")) {
            return jsonResponse({ error: "Hidden/system files cannot be deleted" }, 400);
          }

          try {
            // フォルダ内最後のファイル削除時にGit上でフォルダ自体が消滅しないよう .gitkeep を事前確保
            const segments = targetPath.split("/");
            const folderPath = segments.length > 1 ? segments.slice(0, -1).join("/") : "";
            if (folderPath) {
              const gitkeepUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${folderPath}/.gitkeep`;
              const keepCheck = await fetch(gitkeepUrl, {
                headers: {
                  "User-Agent": "ElisaOfficialApp/1.0",
                  "Accept": "application/vnd.github.v3+json",
                  "Authorization": `token ${pat}`
                }
              });
              if (keepCheck.status === 404) {
                await fetch(gitkeepUrl, {
                  method: "PUT",
                  headers: {
                    "User-Agent": "ElisaOfficialApp/1.0",
                    "Accept": "application/vnd.github.v3+json",
                    "Content-Type": "application/json",
                    "Authorization": `token ${pat}`
                  },
                  body: JSON.stringify({
                    message: `Keep folder ${folderPath} via .gitkeep`,
                    content: "",
                    branch: "main"
                  })
                });
              }
            }

            const ghUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${targetPath}`;
            const ghResp = await fetch(ghUrl, {
              method: "DELETE",
              headers: {
                "User-Agent": "ElisaOfficialApp/1.0",
                "Accept": "application/vnd.github.v3+json",
                "Content-Type": "application/json",
                "Authorization": `token ${pat}`
              },
              body: JSON.stringify({
                message: `Delete asset ${targetPath.split("/").pop()} via admin`,
                sha,
                branch: "main"
              })
            });

            if (ghResp.ok) {
              return jsonResponse({ success: true });
            } else {
              const errData = await ghResp.json().catch(() => ({}));
              return jsonResponse({ success: false, error: errData.message || `Delete failed (${ghResp.status})` }, ghResp.status);
            }
          } catch (err) {
            return jsonResponse({ success: false, error: err.message }, 500);
          }
        }
      } else if (sub === "raw") {
        try {
          const ghUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${targetPath}`;
          const ghResp = await fetch(ghUrl, {
            headers: {
              "User-Agent": "ElisaOfficialApp/1.0",
              "Accept": "application/vnd.github.raw",
              ...(pat ? { "Authorization": `token ${pat}` } : {})
            }
          });

          if (ghResp.ok) {
            const ext = targetPath.split(".").pop().toLowerCase();
            const mimeTypes = {
              png: "image/png",
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              svg: "image/svg+xml",
              webp: "image/webp",
              gif: "image/gif"
            };
            const contentType = mimeTypes[ext] || "application/octet-stream";

            return new Response(ghResp.body, {
              headers: {
                "Content-Type": contentType,
                "Cache-Control": "public, max-age=300",
                ...corsHeaders
              }
            });
          } else {
            return new Response("Not found", { status: 404, headers: corsHeaders });
          }
        } catch (err) {
          return new Response(err.message, { status: 500, headers: corsHeaders });
        }
      }
    }

    // ============================================================
    // 0-3. 全テーブル一括取得 (/api/all)
    // ============================================================
    if (pathParts[0] === "api" && pathParts[1] === "all") {
      const allData = {};
      for (const t of ALL_TABLES) {
        if (PROTECTED_TABLES.includes(t)) continue;
        if (SINGLETON_TABLES.includes(t)) {
          const row = await env.DB.prepare(`SELECT * FROM ${t} WHERE id = 1`).first();
          allData[t] = row || null;
        } else {
          let query = `SELECT * FROM ${t}`;
          if (["movieCategory", "linkList", "shop", "visual", "section"].includes(t)) {
            query += " ORDER BY priority ASC";
          } else if (t === "notice") {
            query += " ORDER BY created_at DESC";
          } else {
            query += " ORDER BY id ASC";
          }
          const { results } = await env.DB.prepare(query).all();
          allData[t] = results || [];
        }
      }
      return jsonResponse(allData);
    }

    // ============================================================
    // 0-3. 保守用エクスポート (/api/export/json, /api/export/sql)
    // ============================================================
    if (pathParts[0] === "api" && pathParts[1] === "export") {
      const authUser = await isAuthorized();
      if (!authUser || authUser.role !== "owner") {
        return forbiddenResponse("管理者（owner）権限が必要です");
      }

      const format = pathParts[2]; // "json" または "sql"
      const dump = {};
      for (const t of ALL_TABLES) {
        const { results } = await env.DB.prepare(`SELECT * FROM ${t} ORDER BY id ASC`).all();
        dump[t] = results || [];
      }

      if (format === "json") {
        return jsonResponse({ exported_at: new Date().toISOString(), tables: dump });
      }

      if (format === "sql") {
        let sqlDump = `-- D1 Database Export (${new Date().toISOString()})\n\n`;
        for (const [t, rows] of Object.entries(dump)) {
          sqlDump += `-- Table: ${t}\n`;
          for (const row of rows) {
            const keys = Object.keys(row);
            const cols = keys.map(k => `\`${k}\``).join(", ");
            const vals = keys.map(k => {
              const val = row[k];
              if (val === null || val === undefined) return "NULL";
              if (typeof val === "number") return val;
              return `'${String(val).replace(/'/g, "''")}'`;
            }).join(", ");
            sqlDump += `INSERT OR REPLACE INTO \`${t}\` (${cols}) VALUES (${vals});\n`;
          }
          sqlDump += "\n";
        }
        return new Response(sqlDump, {
          headers: {
            ...corsHeaders,
            "Content-Type": "application/sql",
            "Content-Disposition": `attachment; filename="d1-export-${Date.now()}.sql"`
          }
        });
      }

      return notFoundResponse();
    }

    // /api/tables/:tableName 形式のルーティング
    if (pathParts[0] !== "api" || pathParts[1] !== "tables" || !pathParts[2]) {
      return notFoundResponse();
    }

    const tableName = pathParts[2];
    const recordId = pathParts[3] ? parseInt(pathParts[3], 10) : null;

    if (!ALL_TABLES.includes(tableName)) {
      return notFoundResponse();
    }

    const method = request.method;

    // ============================================================
    // 1. 読み込み (GET)
    // ============================================================
    if (method === "GET") {
      // 機密テーブルの場合は認可チェック
      if (PROTECTED_TABLES.includes(tableName)) {
        const authorized = await isAuthorized();
        if (!authorized) {
          return notFoundResponse(); // 存在を悟らせないため404
        }
        // admin は githubPAT の参照不可
        if (tableName === "githubPAT" && authorized.role !== "owner") {
          return forbiddenResponse("GitHub PAT 設定へのアクセス権限がありません");
        }
        // editor / writer は whitelist, githubPAT などの管理テーブル参照不可
        if (tableName === "whitelist" && !["owner", "admin"].includes(authorized.role)) {
          return forbiddenResponse("アカウント管理へのアクセス権限がありません");
        }
      }

      // 単一レコードテーブル または ID指定の場合
      if (SINGLETON_TABLES.includes(tableName) || recordId) {
        const targetId = SINGLETON_TABLES.includes(tableName) ? 1 : recordId;
        const record = await env.DB.prepare(
          `SELECT * FROM ${tableName} WHERE id = ?`
        ).bind(targetId).first();

        if (!record) return notFoundResponse();

        // profileのJSON文字列パース
        if (tableName === "profile") {
          if (record.platforms) try { record.platforms = JSON.parse(record.platforms); } catch (e) {}
          if (record.moves) try { record.moves = JSON.parse(record.moves); } catch (e) {}
        }

        // アカウント管理 (whitelist): admin権限の閲覧者には admin以上の権限アカウントのmailをマスク化
        if (tableName === "whitelist") {
          const authorized = await isAuthorized();
          if (authorized && authorized.role === "admin") {
            const roleStr = (record.role || "").toLowerCase();
            if (roleStr === "owner" || roleStr === "admin") {
              record.mail = maskEmail(record.mail);
            }
          }
        }

        return jsonResponse(record);
      }

      // 一覧取得（優先度やIDでソート）
      let query = `SELECT * FROM ${tableName}`;
      if (["movieCategory", "linkList", "shop", "visual", "section"].includes(tableName)) {
        query += " ORDER BY priority ASC";
      } else if (tableName === "notice") {
        query += " ORDER BY created_at DESC";
      } else {
        query += " ORDER BY id ASC";
      }

      const { results } = await env.DB.prepare(query).all();
      let rows = results || [];

      // アカウント管理 (whitelist): admin権限の閲覧者には admin以上の権限アカウントのmailをマスク化
      if (tableName === "whitelist") {
        const authorized = await isAuthorized();
        if (authorized && authorized.role === "admin") {
          rows = rows.map((r) => {
            const roleStr = (r.role || "").toLowerCase();
            if (roleStr === "owner" || roleStr === "admin") {
              return {
                ...r,
                mail: maskEmail(r.mail),
              };
            }
            return r;
          });
        }
      }

      return jsonResponse(rows);
    }

    // ============================================================
    // 2. 書き込み・削除 (POST / PUT / DELETE)
    // ============================================================
    // すべての書き込みは whitelist に登録されているユーザーのみ許可
    const authorized = await isAuthorized();
    if (!authorized) {
      return notFoundResponse(); // 改ざん・不正アクセスを404で遮断
    }

    const userRole = authorized.role || "writer";
    const allowedTables = ROLE_WRITE_PERMISSIONS[userRole] || [];

    // ロールごとのテーブル書き込み権限チェック
    if (!allowedTables.includes(tableName)) {
      return forbiddenResponse(`ロール「${userRole}」にはテーブル「${tableName}」の変更権限がありません`);
    }

    // アカウント管理 (whitelist) に対する admin ロールの追加制約
    if (tableName === "whitelist" && userRole === "admin") {
      if (method === "DELETE" && recordId) {
        const target = await env.DB.prepare(
          "SELECT role FROM whitelist WHERE id = ?"
        ).bind(recordId).first();
        if (target && (target.role === "owner" || target.role === "admin")) {
          return forbiddenResponse("admin権限ではownerまたはadminアカウントを削除できません");
        }
      }
    }

    // --- DELETE ---
    if (method === "DELETE") {
      if (!recordId || SINGLETON_TABLES.includes(tableName)) {
        return notFoundResponse(); // 固定レコードの削除は不可
      }
      if (tableName === "visual" && String(recordId) === "1") {
        return forbiddenResponse("立ち絵・衣装一覧のデフォルトデータ (id: 1) は削除できません");
      }
      const res = await env.DB.prepare(
        `DELETE FROM ${tableName} WHERE id = ?`
      ).bind(recordId).run();

      return jsonResponse({ success: res.success });
    }

    // --- POST / PUT (作成・更新) ---
    if (method === "POST" || method === "PUT") {
      let body;
      try {
        body = await request.json();
      } catch (e) {
        return notFoundResponse();
      }

      // アカウント管理 (whitelist) に対する admin ロールの追加制約
      if (tableName === "whitelist" && userRole === "admin") {
        if (body.role === "owner" || body.role === "admin") {
          return forbiddenResponse("admin権限ではownerまたはadmin権限を付与・設定できません");
        }
        if (method === "PUT" && recordId) {
          const target = await env.DB.prepare(
            "SELECT role FROM whitelist WHERE id = ?"
          ).bind(recordId).first();
          if (target && (target.role === "owner" || target.role === "admin")) {
            return forbiddenResponse("admin権限ではownerまたはadminアカウントを変更できません");
          }
        }
      }

      // 単一レコードテーブル (id=1) のUPSERT処理
      if (SINGLETON_TABLES.includes(tableName)) {
        body.id = 1;
        if (tableName === "profile") {
          if (body.comment && typeof body.comment === "string" && body.comment.length > 75) {
            return jsonResponse({ error: "キャッチフレーズは75文字以内で入力してください" }, 400);
          }
          if (body.message && typeof body.message === "string") {
            const norm = body.message.replace(/\r\n/g, "\n");
            if (norm.length > 180) {
              return jsonResponse({ error: "自己紹介文は180文字以内で入力してください" }, 400);
            }
            const lines = norm.length > 0 ? norm.split("\n") : [];
            if (lines.length > 5) {
              return jsonResponse({ error: "自己紹介文は最大5行以内で入力してください" }, 400);
            }
          }
          if (typeof body.platforms === "object") body.platforms = JSON.stringify(body.platforms);
          if (typeof body.moves === "object") body.moves = JSON.stringify(body.moves);
        }

        const keys = Object.keys(body).filter(k => k !== "created_at" && k !== "updated_at");
        const columns = keys.map(k => `\`${k}\``).join(", ");
        const placeholders = keys.map(() => "?").join(", ");
        const updateSets = keys.filter(k => k !== "id").map(k => `\`${k}\` = excluded.\`${k}\``).join(", ");

        const sql = `
          INSERT INTO ${tableName} (${columns}, updated_at)
          VALUES (${placeholders}, datetime('now'))
          ON CONFLICT(id) DO UPDATE SET
            ${updateSets},
            updated_at = datetime('now')
        `;

        const values = keys.map(k => body[k]);
        try {
          await env.DB.prepare(sql).bind(...values).run();
        } catch (dbErr) {
          // themeConfig テーブルに appIcon カラムがまだ存在しない場合の自動マイグレーション
          if (tableName === "themeConfig" && String(dbErr?.message || "").includes("has no column named appIcon")) {
            try {
              await env.DB.prepare("ALTER TABLE themeConfig ADD COLUMN appIcon TEXT").run();
              await env.DB.prepare(sql).bind(...values).run();
            } catch (alterErr) {
              throw dbErr;
            }
          } else {
            throw dbErr;
          }
        }
        return jsonResponse({ success: true, id: 1 });
      }

      // 通常テーブルの更新 (PUT)
      if (method === "PUT" && recordId) {
        if (tableName === "visual") {
          if (body.defoemed && !body.deformed) body.deformed = body.defoemed;
          delete body.defoemed;
          delete body.costumeThumbnail;
        }
        const keys = Object.keys(body).filter(k => k !== "id" && k !== "created_at" && k !== "updated_at");
        const setClause = keys.map(k => `\`${k}\` = ?`).join(", ") + ", updated_at = datetime('now')";
        const values = [...keys.map(k => body[k]), recordId];

        await env.DB.prepare(
          `UPDATE ${tableName} SET ${setClause} WHERE id = ?`
        ).bind(...values).run();

        return jsonResponse({ success: true, id: recordId });
      }

      // 通常テーブルの新規挿入 (POST)
      if (tableName === "visual") {
        if (body.defoemed && !body.deformed) body.deformed = body.defoemed;
        delete body.defoemed;
        delete body.costumeThumbnail;
      }
      const keys = Object.keys(body).filter(k => k !== "created_at" && k !== "updated_at");
      const columns = keys.map(k => `\`${k}\``).join(", ");
      const placeholders = keys.map(() => "?").join(", ");
      const values = keys.map(k => body[k]);

      const sql = `INSERT INTO ${tableName} (${columns}) VALUES (${placeholders})`;
      const res = await env.DB.prepare(sql).bind(...values).run();

      return jsonResponse({ success: true, id: res.meta.last_row_id || body.id });
    }

    return notFoundResponse();
  }
};
