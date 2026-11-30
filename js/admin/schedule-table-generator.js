/**
 * スケジュール表画像生成モーダル (クライアントサイド Canvas 合成)
 *
 * レイヤー順 (奥 → 手前):
 *   1. キャラクター立ち絵 (assets/schedule/image 内画像を表示フレームにフィット描画)
 *   2. 背景 (schedule_background.png / 立ち絵が見える透過窓つき)
 *   3. スケジュール枠 (large / small x2 / holiday) + コメント枠 (comment.png)
 *   4. 日にち画像 (date.png)
 *   5. 曜日画像 (monday.png ...)
 *   6. テキスト (日付 / 時間・タイトル / コメント)
 */

import { api } from "../common/api-client.js";
import { Modal } from "../common/modal.js";
import { Toast } from "../common/toast.js?v=20261025_single_toast";

const CANVAS_W = 1920;
const CANVAS_H = 1080;
const TABLE_DIR = "assets/schedule/table";
const IMAGE_DIR = "assets/schedule/image";
const DEFAULT_IMAGES = ["schedule_image1.jpg"];

const DAY_FILES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_LABELS = ["月", "火", "水", "木", "金", "土", "日"];

const IMG_PATHS = {
  background: `${TABLE_DIR}/schedule_background.png`,
  large: `${TABLE_DIR}/schedule_frame_large.png`,
  small: `${TABLE_DIR}/schedule_frame_small.png`,
  holiday: `${TABLE_DIR}/schedule_frame_holiday.png`,
  comment: `${TABLE_DIR}/comment.png`,
  date: `${TABLE_DIR}/date.png`,
};

// ---- レイアウト定数 (1920x1080 基準) ----
const ROW_X = 108; // スケジュール枠の左端
const ROW_W = 1052; // スケジュール枠の幅 (1557x164 を縮小)
const ROW_Y0 = 202; // 1行目の上端
const ROW_PITCH = 120; // 行ピッチ
const ROW_H = 111; // 枠の高さ
const SMALL_GAP = 12; // 2枠の間隔
const DATE_W = 112; // 日にち丸枠 (枠の左上にはみ出して配置)
const DATE_H = 110;
const DATE_X = 13;
const DATE_DY = -22; // 丸枠の上端 = 行上端 + DATE_DY
const DAY_ICON_W = 70; // 曜日バッジ (丸枠の右下)
const DAY_ICON_H = 67;
const DAY_ICON_X = 98;
const DAY_ICON_DY = 45;
const COMMENT_RECT = { x: 1178, y: 892, w: 731, h: 180 };
// 背景画像 (schedule_background.png) 右側の表示フレーム透過窓 (X=1234..1842, Y=237..853)
const STANDING_FRAME = { x: 1234, y: 237, w: 609, h: 617 };

const FONT_FAMILY = '"Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, sans-serif';

// ---- 立ち絵ライブラリキャッシュ (assets/schedule/image) ----
const scheduleImageSet = new Set(DEFAULT_IMAGES);
const uploadedDataUrlMap = new Map();

function resolveScheduleImageUrl(fileOrUrl) {
  if (!fileOrUrl) return `${IMAGE_DIR}/${DEFAULT_IMAGES[0]}`;
  if (uploadedDataUrlMap.has(fileOrUrl)) return uploadedDataUrlMap.get(fileOrUrl);
  if (
    fileOrUrl.startsWith("http://") ||
    fileOrUrl.startsWith("https://") ||
    fileOrUrl.startsWith("data:") ||
    fileOrUrl.startsWith("blob:") ||
    fileOrUrl.startsWith("assets/")
  ) {
    return fileOrUrl;
  }
  return api.resolveAssetUrl(fileOrUrl, "schedule/image");
}

async function fetchScheduleImageFiles() {
  let files = null;
  try {
    const workerRes = await api.request(
      `/api/github/contents?path=${encodeURIComponent(IMAGE_DIR)}`,
      { method: "GET" },
      true
    );
    if (workerRes && workerRes.success && Array.isArray(workerRes.files)) {
      files = workerRes.files;
    }
  } catch (e) {}

  if (!files) {
    try {
      let patRecord = null;
      try {
        patRecord = await api.getTable("githubPAT", 1, true);
      } catch (e) {}
      const owner = patRecord?.github_repo_owner || "elisafoster";
      const repo = patRecord?.github_repo_name || "elisafoster";
      const pat = patRecord?.github_pat;
      const headers = { Accept: "application/vnd.github.v3+json" };
      if (pat) headers["Authorization"] = `token ${pat}`;
      const ghUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${IMAGE_DIR}`;
      const res = await fetch(ghUrl, { headers });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) files = data;
      }
    } catch (e) {}
  }

  if (Array.isArray(files)) {
    files.forEach((item) => {
      const name = typeof item === "string" ? item : item?.name;
      const type = typeof item === "string" ? "file" : item?.type;
      if (type === "file" && name && !name.startsWith(".")) {
        scheduleImageSet.add(name);
      }
    });
  }
  return Array.from(scheduleImageSet);
}

// ---- ユーティリティ ----
const pad2 = (n) => String(n).padStart(2, "0");
const fmtYmd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function parseYmd(str) {
  const m = String(str || "").trim().replace(/\//g, "-").match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function normalizeYmd(str) {
  const d = parseYmd(str);
  return d ? fmtYmd(d) : "";
}

function getMonday(base) {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const dow = d.getDay(); // 0:日 ... 6:土
  const diff = dow === 0 ? -6 : 1 - dow;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDays(d, n) {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() + n);
  return r;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const imageCache = new Map();
function loadImage(src) {
  if (!src) return Promise.resolve(null);
  if (imageCache.has(src)) return imageCache.get(src);
  const p = new Promise((resolve) => {
    const img = new Image();
    if (/^https?:/i.test(src)) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => {
      console.warn("[ScheduleTable] 画像の読み込みに失敗:", src);
      resolve(null);
    };
    img.src = src;
  });
  imageCache.set(src, p);
  return p;
}

function formatTime(t) {
  const s = String(t || "").trim();
  if (!s) return "";
  const m = s.match(/(\d{1,2}):(\d{2})/);
  return m ? `${pad2(Number(m[1]))}:${m[2]}~` : s;
}

/** 幅に収まるようフォントサイズを縮小して描画 */
function fitText(ctx, text, maxW, startSize, weight = "800") {
  let size = startSize;
  while (size > 12) {
    ctx.font = `${weight} ${size}px ${FONT_FAMILY}`;
    if (ctx.measureText(text).width <= maxW) break;
    size -= 1;
  }
  return size;
}

/** 時間チップ (角丸の青いラベル) を描画。左上座標を指定 */
function drawTimeChip(ctx, text, x, y) {
  const h = 29;
  ctx.font = `800 20px ${FONT_FAMILY}`;
  const w = ctx.measureText(text).width + 26;
  const r = h / 2;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, "#4b9be0");
  g.addColorStop(1, "#2563a8");
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(text, x + w / 2, y + h / 2 + 7);
}

function drawOutlinedText(ctx, text, x, y, { fill = "#1e293b", stroke = null, lineWidth = 0 } = {}) {
  if (stroke && lineWidth > 0) {
    ctx.lineJoin = "round";
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = stroke;
    ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

/** コメント文の折り返し描画 */
function wrapLines(ctx, text, maxW) {
  const lines = [];
  String(text || "").split(/\r?\n/).forEach((para) => {
    if (para === "") {
      lines.push("");
      return;
    }
    let cur = "";
    for (const ch of Array.from(para)) {
      if (ctx.measureText(cur + ch).width > maxW && cur) {
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    lines.push(cur);
  });
  return lines;
}

/**
 * 画像を描画
 */
export async function renderTable(canvas, state) {
  const ctx = canvas.getContext("2d");
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

  const standingSrc = resolveScheduleImageUrl(state.standingFile || state.standingUrl);

  const [bg, frameLarge, frameSmall, frameHoliday, commentImg, dateImg, standing, ...dayImgs] = await Promise.all([
    loadImage(IMG_PATHS.background),
    loadImage(IMG_PATHS.large),
    loadImage(IMG_PATHS.small),
    loadImage(IMG_PATHS.holiday),
    loadImage(IMG_PATHS.comment),
    loadImage(IMG_PATHS.date),
    loadImage(standingSrc),
    ...DAY_FILES.map((f) => loadImage(`${TABLE_DIR}/${f}.png`)),
  ]);

  // 1. 立ち絵 (最背面 / 表示フレームの透過窓にフィットするようクリップ＋位置・ズーム調整反映)
  if (standing) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(STANDING_FRAME.x, STANDING_FRAME.y, STANDING_FRAME.w, STANDING_FRAME.h);
    ctx.clip();
    const baseScale = Math.max(STANDING_FRAME.w / standing.width, STANDING_FRAME.h / standing.height);
    const tf = state.standingTransform || {};
    const zoom = typeof tf.zoom === "number" && tf.zoom > 0 ? tf.zoom : 1;
    const offsetX = typeof tf.offsetX === "number" ? tf.offsetX : 0;
    const offsetY = typeof tf.offsetY === "number" ? tf.offsetY : 0;
    const scale = baseScale * zoom;
    const drawW = standing.width * scale;
    const drawH = standing.height * scale;
    const drawX = STANDING_FRAME.x + (STANDING_FRAME.w - drawW) / 2 + offsetX;
    const drawY = STANDING_FRAME.y + (STANDING_FRAME.h - drawH) / 2 + offsetY;
    ctx.drawImage(standing, drawX, drawY, drawW, drawH);
    ctx.restore();
  }

  // 2. 背景
  if (bg) {
    ctx.drawImage(bg, 0, 0, CANVAS_W, CANVAS_H);
  } else {
    ctx.fillStyle = "#bfe6fb";
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }

  ctx.textBaseline = "alphabetic";

  // 3〜6. 各曜日
  for (let i = 0; i < 7; i++) {
    const rowY = ROW_Y0 + i * ROW_PITCH;
    const picks = [state.rows[i].s1, state.rows[i].s2].filter(Boolean);

    // 3. スケジュール枠
    const smallW = (ROW_W - SMALL_GAP) / 2;
    const smallH = (frameSmall ? frameSmall.height / frameSmall.width : 164 / 782) * smallW;
    if (picks.length === 0) {
      if (frameHoliday) ctx.drawImage(frameHoliday, ROW_X, rowY, ROW_W, ROW_H);
    } else if (picks.length === 1) {
      if (frameLarge) ctx.drawImage(frameLarge, ROW_X, rowY, ROW_W, ROW_H);
    } else if (frameSmall) {
      ctx.drawImage(frameSmall, ROW_X, rowY, smallW, smallH);
      ctx.drawImage(frameSmall, ROW_X + ROW_W - smallW, rowY, smallW, smallH);
    }

    // 4〜6 は全行の枠を描いた後にまとめて描画する (丸枠が前の行の枠・バッジに隠れないように)

    // 6-b. スケジュール文字 (時間はチップ表示で枠の左上 / タイトルはその下、large・small共通フォントサイズ)
    const BASE_TITLE_SIZE = 42;
    const chipY = rowY + 8;
    const titleYWithTime = rowY + 80;
    const innerCenterY = rowY + 54;
    if (picks.length === 1) {
      const s = picks[0];
      const time = formatTime(s.time);
      const areaX = ROW_X + 100;
      const areaW = ROW_W - 100 - 150;
      ctx.textAlign = "left";
      const titleSize = fitText(ctx, s.title, areaW, BASE_TITLE_SIZE);
      ctx.font = `800 ${titleSize}px ${FONT_FAMILY}`;
      drawOutlinedText(ctx, s.title, areaX, time ? titleYWithTime : innerCenterY + titleSize * 0.34, { fill: "#1e293b" });
      if (time) drawTimeChip(ctx, time, ROW_X + 40, chipY);
    } else if (picks.length === 2) {
      picks.forEach((s, k) => {
        const fx = k === 0 ? ROW_X : ROW_X + ROW_W - smallW;
        const areaX = fx + (k === 0 ? 100 : 60);
        const areaW = smallW - (k === 0 ? 100 : 60) - 90;
        const time = formatTime(s.time);
        ctx.textAlign = "left";
        const titleSize = fitText(ctx, s.title, areaW, BASE_TITLE_SIZE);
        ctx.font = `800 ${titleSize}px ${FONT_FAMILY}`;
        drawOutlinedText(ctx, s.title, areaX, time ? titleYWithTime : innerCenterY + titleSize * 0.34, { fill: "#1e293b" });
        if (time) drawTimeChip(ctx, time, fx + (k === 0 ? 40 : 32), chipY);
      });
    }
  }

  // 4. 日にち画像 + 日付テキスト (枠の左上にはみ出して配置)
  for (let i = 0; i < 7; i++) {
    const day = addDays(state.monday, i);
    const dateTop = ROW_Y0 + i * ROW_PITCH + DATE_DY;
    const cx = DATE_X + DATE_W / 2;
    const cy = dateTop + DATE_H / 2;
    if (dateImg) ctx.drawImage(dateImg, DATE_X, dateTop, DATE_W, DATE_H);
    ctx.font = `900 25px ${FONT_FAMILY}`;
    const dateStyle = { fill: "#6b4a1e", stroke: "#fff8e6", lineWidth: 3.5 };
    ctx.textAlign = "right";
    drawOutlinedText(ctx, String(day.getMonth() + 1), cx - 6, cy + 13, dateStyle);
    ctx.textAlign = "left";
    drawOutlinedText(ctx, String(day.getDate()), cx + 4, cy + 30, dateStyle);
  }

  // 5. 曜日画像 (丸枠の右下 / 日にち画像より手前)
  for (let i = 0; i < 7; i++) {
    const dayImg = dayImgs[i];
    if (dayImg) ctx.drawImage(dayImg, DAY_ICON_X, ROW_Y0 + i * ROW_PITCH + DAY_ICON_DY, DAY_ICON_W, DAY_ICON_H);
  }

  // 3. コメント枠 + 6-c. コメントテキスト
  const cr = COMMENT_RECT;
  if (commentImg) ctx.drawImage(commentImg, cr.x, cr.y, cr.w, cr.h);
  const comment = String(state.comment || "").trim();
  if (comment) {
    const padX = cr.w * 0.1;
    const padY = cr.h * 0.18;
    const maxW = cr.w - padX * 2;
    const maxH = cr.h - padY * 2;
    ctx.textAlign = "center";
    let size = 30;
    let lines = [];
    let lineH = 0;
    while (size >= 14) {
      ctx.font = `800 ${size}px ${FONT_FAMILY}`;
      lines = wrapLines(ctx, comment, maxW);
      lineH = size * 1.3;
      if (lines.length * lineH <= maxH) break;
      size -= 1;
    }
    const totalH = lines.length * lineH;
    let y = cr.y + cr.h / 2 - totalH / 2 + size * 0.95;
    lines.forEach((ln) => {
      drawOutlinedText(ctx, ln, cr.x + cr.w / 2, y, { fill: "#0b3b66", stroke: "rgba(255,255,255,0.85)", lineWidth: 5 });
      y += lineH;
    });
  }
}

/**
 * スケジュール表立ち絵 画像アップロードモーダル (assets/schedule/image へ保存)
 */
function openScheduleTableImageUploadModal({ schedules, savedState }) {
  const wrap = document.createElement("div");
  wrap.className = "admin-upload-dialog-wrap";

  let selectedImg = null;
  let currentBlob = null;
  let isSizeValid = true;

  // 表示フレーム (609x617) と同比率の高解像度クロップキャンバス
  const targetW = 900;
  const targetH = 912;
  const maxSizeBytes = 2 * 1024 * 1024; // 2MB
  const maxKB = Math.round(maxSizeBytes / 1024);

  wrap.innerHTML = `
    <div style="font-size: 0.88rem; color: #94a3b8; background: rgba(15, 23, 42, 0.6); padding: 12px 16px; border-radius: var(--radius-sm); border: 1px solid rgba(255, 255, 255, 0.08); line-height: 1.6;">
      <div>項目: <strong style="color: #60a5fa; font-size: 0.95rem;">スケジュール表 キャラクター画像</strong> (保存先: <code>${esc(IMAGE_DIR)}</code>)</div>
      <div>対応形式: <code>.png, .jpg, .jpeg, .webp</code> ｜ 容量上限: <code>2MB (${maxKB} KB)</code> ｜ フレーム比率: <code>${targetW} × ${targetH} px (表示枠フィット)</code></div>
    </div>

    <div class="admin-upload-dropzone" id="upload-dropzone-schedtbl">
      <input type="file" id="upload-file-input-schedtbl" accept=".png,.jpg,.jpeg,.webp" style="display: none;" />
      <span style="font-size: 2.2rem;">📁</span>
      <div style="font-weight: 700; color: #f8fafc; font-size: 1rem;">画像ファイルを選択</div>
      <div style="font-size: 0.8rem; color: #94a3b8;">クリックしてスケジュール表のフレームに表示する画像を選択してください</div>
    </div>

    <div id="crop-stage-schedtbl" class="admin-upload-crop-wrapper" style="display: none;">
      <div class="crop-header">
        <div class="crop-header-title">
          <span>✂</span>
          <span>表示フレーム合わせ (${targetW}×${targetH})</span>
        </div>
        <div class="crop-header-hint">ドラッグで移動 / スライダーでズーム</div>
      </div>

      <div class="admin-upload-crop-container">
        <div class="crop-canvas-box">
          <canvas id="crop-canvas-schedtbl" class="admin-upload-crop-canvas"></canvas>
        </div>
      </div>

      <div class="crop-controls">
        <div class="crop-zoom-label">
          <span>🔍</span> <span>ズーム:</span>
        </div>
        <input type="range" id="crop-zoom-slider-schedtbl" class="crop-zoom-slider" min="0.1" max="3" step="0.005" value="1" />
        <button type="button" id="crop-cover-btn-schedtbl" class="crop-btn">枠にフィット</button>
        <button type="button" id="crop-contain-btn-schedtbl" class="crop-btn">全体表示</button>
        <button type="button" id="crop-center-btn-schedtbl" class="crop-btn">中央揃え</button>
      </div>

      <div class="crop-status-card">
        <div class="crop-resolution-label">
          仕上がり解像度: <strong class="crop-resolution-val">${targetW} × ${targetH} px</strong>
        </div>
        <span id="crop-size-badge-schedtbl" class="crop-size-badge is-ok">-- KB / ${maxKB} KB OK</span>
      </div>
    </div>

    <div class="admin-form-group" style="margin-bottom: 0;">
      <label class="admin-form-label">
        ファイル名 (半角英数字, ハイフン, アンダースコアのみ)
        <span class="admin-form-label-required">*必須</span>
      </label>
      <div style="display: flex; align-items: center; gap: 8px;">
        <input class="admin-form-input" id="upload-filename-input-schedtbl" placeholder="例: schedule_image2" style="flex: 1;" />
        <span id="upload-ext-label-schedtbl" style="color: #60a5fa; font-weight: 700; font-size: 0.95rem;">.jpg</span>
      </div>
      <span id="upload-name-error-schedtbl" style="color: #f87171; font-size: 0.78rem; display: none; margin-top: 4px;">
        半角英数字、ハイフン、アンダースコアのみ使用可能です
      </span>
    </div>
  `;

  const footer = document.createElement("div");
  footer.style.cssText = "display: flex; justify-content: flex-end; gap: 12px; width: 100%;";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "app-btn app-btn-secondary";
  cancelBtn.textContent = "キャンセル";

  const uploadBtn = document.createElement("button");
  uploadBtn.type = "button";
  uploadBtn.className = "app-btn app-btn-primary";
  uploadBtn.textContent = "アップロード";
  uploadBtn.disabled = true;

  footer.appendChild(cancelBtn);
  footer.appendChild(uploadBtn);

  const dropzone = wrap.querySelector("#upload-dropzone-schedtbl");
  const fileInput = wrap.querySelector("#upload-file-input-schedtbl");
  const cropStage = wrap.querySelector("#crop-stage-schedtbl");
  const cropCanvas = wrap.querySelector("#crop-canvas-schedtbl");
  const zoomSlider = wrap.querySelector("#crop-zoom-slider-schedtbl");
  const coverBtn = wrap.querySelector("#crop-cover-btn-schedtbl");
  const containBtn = wrap.querySelector("#crop-contain-btn-schedtbl");
  const centerBtn = wrap.querySelector("#crop-center-btn-schedtbl");
  const sizeBadge = wrap.querySelector("#crop-size-badge-schedtbl");
  const nameInput = wrap.querySelector("#upload-filename-input-schedtbl");
  const extLabel = wrap.querySelector("#upload-ext-label-schedtbl");
  const nameError = wrap.querySelector("#upload-name-error-schedtbl");

  dropzone.onclick = () => fileInput.click();

  let scale = 1;
  let coverScale = 1;
  let containScale = 1;
  let centerX = targetW / 2;
  let centerY = targetH / 2;

  const checkUploadBtnState = () => {
    const val = nameInput.value.trim();
    const isValid = /^[a-zA-Z0-9_-]+$/.test(val);
    uploadBtn.disabled = !selectedImg || !isValid || !isSizeValid;
  };

  const renderCanvas = () => {
    if (!selectedImg) return;
    const ctx = cropCanvas.getContext("2d");
    ctx.clearRect(0, 0, targetW, targetH);

    const drawW = selectedImg.naturalWidth * scale;
    const drawH = selectedImg.naturalHeight * scale;
    const drawX = centerX - drawW / 2;
    const drawY = centerY - drawH / 2;

    ctx.drawImage(selectedImg, drawX, drawY, drawW, drawH);
  };

  let sizeCalcTimer = null;
  const scheduleSizeUpdate = (immediate = false) => {
    if (sizeCalcTimer) clearTimeout(sizeCalcTimer);
    const calculateSize = () => {
      if (!selectedImg) return;
      const ext = extLabel.textContent.toLowerCase();
      let mimeType = "image/jpeg";
      let quality = 0.88;
      if (ext === ".png") {
        mimeType = "image/png";
        quality = undefined;
      } else if (ext === ".webp") {
        mimeType = "image/webp";
        quality = 0.88;
      }

      cropCanvas.toBlob(
        (blob) => {
          if (!blob) return;
          currentBlob = blob;
          const sizeKB = (blob.size / 1024).toFixed(1);
          const isOver = blob.size > maxSizeBytes;
          if (isOver) {
            sizeBadge.className = "crop-size-badge is-over";
            sizeBadge.textContent = `${sizeKB} KB / ${maxKB} KB 超過`;
            isSizeValid = false;
          } else {
            sizeBadge.className = "crop-size-badge is-ok";
            sizeBadge.textContent = `${sizeKB} KB / ${maxKB} KB OK`;
            isSizeValid = true;
          }
          checkUploadBtnState();
        },
        mimeType,
        quality
      );
    };

    if (immediate) calculateSize();
    else sizeCalcTimer = setTimeout(calculateSize, 90);
  };

  let isDragging = false;
  let startX = 0;
  let startY = 0;
  let startCenterX = 0;
  let startCenterY = 0;

  const onDragStart = (clientX, clientY) => {
    if (!selectedImg) return;
    isDragging = true;
    startX = clientX;
    startY = clientY;
    startCenterX = centerX;
    startCenterY = centerY;
    cropCanvas.classList.add("is-dragging");
  };

  const onDragMove = (clientX, clientY) => {
    if (!isDragging || !selectedImg) return;
    const rect = cropCanvas.getBoundingClientRect();
    const factorX = targetW / rect.width;
    const factorY = targetH / rect.height;
    centerX = startCenterX + (clientX - startX) * factorX;
    centerY = startCenterY + (clientY - startY) * factorY;
    renderCanvas();
    scheduleSizeUpdate(false);
  };

  const onDragEnd = () => {
    if (!isDragging) return;
    isDragging = false;
    cropCanvas.classList.remove("is-dragging");
    scheduleSizeUpdate(true);
  };

  cropCanvas.addEventListener("mousedown", (e) => {
    e.preventDefault();
    onDragStart(e.clientX, e.clientY);
  });
  const handleWindowMouseMove = (e) => {
    if (isDragging) onDragMove(e.clientX, e.clientY);
  };
  const handleWindowMouseUp = () => {
    if (isDragging) onDragEnd();
  };
  window.addEventListener("mousemove", handleWindowMouseMove);
  window.addEventListener("mouseup", handleWindowMouseUp);

  cropCanvas.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 1) onDragStart(e.touches[0].clientX, e.touches[0].clientY);
    },
    { passive: false }
  );
  const handleWindowTouchMove = (e) => {
    if (isDragging && e.touches.length === 1) onDragMove(e.touches[0].clientX, e.touches[0].clientY);
  };
  const handleWindowTouchEnd = () => {
    if (isDragging) onDragEnd();
  };
  window.addEventListener("touchmove", handleWindowTouchMove, { passive: false });
  window.addEventListener("touchend", handleWindowTouchEnd);

  const cleanupListeners = () => {
    window.removeEventListener("mousemove", handleWindowMouseMove);
    window.removeEventListener("mouseup", handleWindowMouseUp);
    window.removeEventListener("touchmove", handleWindowTouchMove);
    window.removeEventListener("touchend", handleWindowTouchEnd);
  };

  cancelBtn.onclick = () => {
    cleanupListeners();
    openScheduleTableGenerator({ schedules, restoreState: savedState });
  };

  cropCanvas.addEventListener(
    "wheel",
    (e) => {
      if (!selectedImg) return;
      e.preventDefault();
      const zoomFactor = e.deltaY < 0 ? 1.05 : 0.95;
      const minS = parseFloat(zoomSlider.min);
      const maxS = parseFloat(zoomSlider.max);
      scale = Math.max(minS, Math.min(maxS, scale * zoomFactor));
      zoomSlider.value = scale;
      renderCanvas();
      scheduleSizeUpdate(false);
    },
    { passive: false }
  );

  zoomSlider.oninput = (e) => {
    scale = parseFloat(e.target.value);
    renderCanvas();
    scheduleSizeUpdate(false);
  };

  coverBtn.onclick = () => {
    if (!selectedImg) return;
    scale = coverScale;
    centerX = targetW / 2;
    centerY = targetH / 2;
    zoomSlider.value = scale;
    renderCanvas();
    scheduleSizeUpdate(true);
  };

  containBtn.onclick = () => {
    if (!selectedImg) return;
    scale = containScale;
    centerX = targetW / 2;
    centerY = targetH / 2;
    zoomSlider.value = scale;
    renderCanvas();
    scheduleSizeUpdate(true);
  };

  centerBtn.onclick = () => {
    if (!selectedImg) return;
    centerX = targetW / 2;
    centerY = targetH / 2;
    renderCanvas();
    scheduleSizeUpdate(true);
  };

  fileInput.onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const ext = file.name.substring(file.name.lastIndexOf(".")).toLowerCase() || ".jpg";
    extLabel.textContent = ext;

    const baseName = file.name.substring(0, file.name.lastIndexOf(".")).replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!nameInput.value) {
      nameInput.value = baseName || "schedule_image";
    }

    const reader = new FileReader();
    reader.onload = (loadEvt) => {
      const img = new Image();
      img.onload = () => {
        selectedImg = img;
        cropCanvas.width = targetW;
        cropCanvas.height = targetH;

        coverScale = Math.max(targetW / img.naturalWidth, targetH / img.naturalHeight);
        containScale = Math.min(targetW / img.naturalWidth, targetH / img.naturalHeight);
        // デフォルトで表示フレームに隙間なくフィット (cover)
        scale = coverScale;
        centerX = targetW / 2;
        centerY = targetH / 2;

        zoomSlider.min = (containScale * 0.15).toFixed(4);
        zoomSlider.max = Math.max(coverScale * 4, 3.5).toFixed(4);
        zoomSlider.step = "0.002";
        zoomSlider.value = scale;

        renderCanvas();
        scheduleSizeUpdate(true);

        cropStage.style.display = "flex";
        checkUploadBtnState();
      };
      img.src = loadEvt.target.result;
    };
    reader.readAsDataURL(file);
  };

  nameInput.oninput = () => {
    const val = nameInput.value.trim();
    const isValid = /^[a-zA-Z0-9_-]+$/.test(val);
    nameError.style.display = val && !isValid ? "block" : "none";
    checkUploadBtnState();
  };

  uploadBtn.onclick = async () => {
    const fileNameRaw = nameInput.value.trim();
    if (!fileNameRaw || !/^[a-zA-Z0-9_-]+$/.test(fileNameRaw)) {
      nameError.style.display = "block";
      return;
    }
    if (!isSizeValid || !currentBlob) {
      alert("容量が制限を超えています。縮小またはファイルサイズを調整してください。");
      return;
    }

    const ext = extLabel.textContent;
    const fullFileName = `${fileNameRaw}${ext}`;
    const uploadPath = `${IMAGE_DIR}/${fullFileName}`;

    uploadBtn.disabled = true;
    uploadBtn.textContent = "アップロード中...";

    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(currentBlob);
      });
      const base64Data = String(dataUrl).split(",")[1];

      let patRecord = null;
      try {
        patRecord = await api.getTable("githubPAT", 1, true);
      } catch (e) {}

      const owner = patRecord?.github_repo_owner || "elisafoster";
      const repo = patRecord?.github_repo_name || "elisafoster";
      const pat = patRecord?.github_pat;

      if (!pat) {
        Toast.error("GitHub PATが未設定です。管理画面の『GitHub PAT』設定を確認してください。");
        scheduleImageSet.add(fullFileName);
        uploadedDataUrlMap.set(fullFileName, dataUrl);
        imageCache.delete(dataUrl);
        savedState.standingFile = fullFileName;
        cleanupListeners();
        openScheduleTableGenerator({ schedules, restoreState: savedState });
        return;
      }

      const ghUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${uploadPath}`;

      let sha = null;
      try {
        const checkRes = await fetch(ghUrl, {
          headers: {
            Authorization: `token ${pat}`,
            Accept: "application/vnd.github.v3+json",
          },
        });
        if (checkRes.ok) {
          const fileInfo = await checkRes.json();
          sha = fileInfo.sha;
        }
      } catch (e) {}

      if (sha) {
        alert(`同名のファイル (${fullFileName}) が既に ${IMAGE_DIR} に存在します。別のファイル名を指定してください。`);
        uploadBtn.disabled = false;
        uploadBtn.textContent = "アップロード";
        return;
      }

      const putRes = await fetch(ghUrl, {
        method: "PUT",
        headers: {
          Authorization: `token ${pat}`,
          "Content-Type": "application/json",
          Accept: "application/vnd.github.v3+json",
        },
        body: JSON.stringify({
          message: `Upload ${fullFileName} to ${IMAGE_DIR} via admin`,
          content: base64Data,
          branch: "main",
        }),
      });

      if (!putRes.ok) {
        const errData = await putRes.json().catch(() => ({}));
        throw new Error(errData.message || `GitHub API エラー (${putRes.status})`);
      }

      Toast.success(`${fullFileName} をアップロードしました`);
      scheduleImageSet.add(fullFileName);
      // GitHub Pages 反映待ちの間も即座にプレビュー・PNG出力できるようDataURLをキャッシュ
      uploadedDataUrlMap.set(fullFileName, dataUrl);
      imageCache.delete(dataUrl);
      savedState.standingFile = fullFileName;

      cleanupListeners();
      openScheduleTableGenerator({ schedules, restoreState: savedState });
    } catch (err) {
      console.error("[ScheduleTable Upload Error]:", err);
      Toast.error(`アップロードに失敗しました: ${err.message}`);
      uploadBtn.disabled = false;
      uploadBtn.textContent = "アップロード";
    }
  };

  Modal.open({
    title: "スケジュール表 キャラクター画像のアップロード",
    content: wrap,
    footer,
    isLarge: true,
    onClose: () => cleanupListeners(),
  });
}

/**
 * モーダルを開く
 * @param {Object} opts
 * @param {Array} opts.schedules - スケジュールレコード一覧
 * @param {Object} [opts.restoreState] - アップロード画面から戻った際の復元状態
 */
export async function openScheduleTableGenerator({ schedules = [], restoreState = null } = {}) {
  // スケジュールを日付別に整理 (id昇順)
  const byDate = new Map();
  schedules.forEach((s) => {
    const ymd = normalizeYmd(s.schedule_at);
    if (!ymd) return;
    if (!byDate.has(ymd)) byDate.set(ymd, []);
    byDate.get(ymd).push({
      id: Number(s.id),
      title: String(s.title || "").trim() || `(無題 #${s.id})`,
      time: s.time || "",
      active: !(s.is_active === 0 || s.is_active === false || s.is_active === "0"),
    });
  });
  byDate.forEach((list) => list.sort((a, b) => a.id - b.id));

  // assets/schedule/image 内の画像ファイル一覧を取得
  const imageFiles = await fetchScheduleImageFiles();
  const initialFile =
    restoreState?.standingFile && imageFiles.includes(restoreState.standingFile)
      ? restoreState.standingFile
      : imageFiles[0] || DEFAULT_IMAGES[0];

  const state = {
    monday: restoreState?.monday ? getMonday(new Date(restoreState.monday)) : getMonday(new Date()),
    rows: Array.from({ length: 7 }, () => ({ s1: null, s2: null })),
    comment: restoreState?.comment ?? "",
    standingFile: initialFile,
    standingTransform: restoreState?.standingTransform
      ? { ...restoreState.standingTransform }
      : { offsetX: 0, offsetY: 0, zoom: 1 },
  };

  // ---- DOM ----
  const wrap = document.createElement("div");
  wrap.className = "admin-schedtbl-wrap";
  wrap.innerHTML = `
    <div class="admin-schedtbl-controls">
      <div class="admin-schedtbl-week-bar">
        <button type="button" class="app-btn app-btn-secondary admin-schedtbl-week-btn" data-act="prev">◀ 前週</button>
        <div class="admin-schedtbl-week-center">
          <div class="admin-schedtbl-week-label" id="schedtbl-week-label"></div>
          <input type="date" class="admin-form-input admin-schedtbl-week-date" id="schedtbl-week-date" title="この日を含む週(月〜日)を選択" />
        </div>
        <button type="button" class="app-btn app-btn-secondary admin-schedtbl-week-btn" data-act="next">次週 ▶</button>
      </div>
      <div class="admin-schedtbl-week-sub">
        <button type="button" class="app-btn app-btn-secondary admin-schedtbl-today-btn" data-act="today">今週に戻す</button>
      </div>

      <div class="admin-schedtbl-rows" id="schedtbl-rows"></div>

      <div class="admin-form-group">
        <label class="admin-form-label">コメント・補足 (右下の告知枠に表示)</label>
        <textarea class="admin-form-input" id="schedtbl-comment" rows="3" placeholder="例: #ELISA配信 / 予定は変更になる場合があります">${esc(state.comment)}</textarea>
      </div>

      <div class="admin-form-group">
        <label class="admin-form-label">キャラクター立ち絵 <span style="color:#64748b;font-weight:400;font-size:0.78rem;">(${esc(IMAGE_DIR)})</span></label>
        <div style="display: flex; gap: 8px; align-items: center;">
          <select class="admin-form-input" id="schedtbl-standing" style="flex: 1; min-width: 0;"></select>
          <button type="button" class="app-btn app-btn-secondary" id="schedtbl-upload-btn" style="white-space: nowrap; padding: 8px 14px; font-size: 0.85rem; flex-shrink: 0;">
            📁 アップロード
          </button>
        </div>
      </div>
    </div>

    <div class="admin-schedtbl-preview">
      <div class="admin-schedtbl-preview-title">👁️ プレビュー (1920 × 1080 px)</div>
      <div class="admin-schedtbl-canvas-box">
        <canvas id="schedtbl-canvas" width="${CANVAS_W}" height="${CANVAS_H}"></canvas>
      </div>
      <p class="admin-schedtbl-note">※設定内容がリアルタイムに反映されます。ダウンロードはPNG形式です。</p>
    </div>
  `;

  const footer = document.createElement("div");
  footer.style.cssText = "display:flex;justify-content:flex-end;gap:12px;width:100%;flex-wrap:wrap;";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "app-btn app-btn-secondary";
  closeBtn.textContent = "閉じる";
  closeBtn.onclick = () => Modal.close();
  const dlBtn = document.createElement("button");
  dlBtn.type = "button";
  dlBtn.className = "app-btn app-btn-primary";
  dlBtn.textContent = "スケジュール表作成";
  footer.appendChild(closeBtn);
  footer.appendChild(dlBtn);

  Modal.open({ title: "スケジュール表の生成", content: wrap, footer, isLarge: true });
  const modalContainer = Modal.activeModal?.backdrop?.querySelector(".app-modal-container");
  if (modalContainer) modalContainer.classList.add("admin-schedtbl-modal");

  const $ = (sel) => wrap.querySelector(sel);
  const weekLabel = $("#schedtbl-week-label");
  const weekDate = $("#schedtbl-week-date");
  const rowsEl = $("#schedtbl-rows");
  const commentEl = $("#schedtbl-comment");
  const standingEl = $("#schedtbl-standing");
  const uploadOpenBtn = $("#schedtbl-upload-btn");
  const canvas = $("#schedtbl-canvas");

  // 立ち絵セレクト (assets/schedule/image)
  standingEl.innerHTML = imageFiles
    .map((fn) => `<option value="${esc(fn)}" ${fn === state.standingFile ? "selected" : ""}>${esc(fn)}</option>`)
    .join("");
  standingEl.onchange = () => {
    state.standingFile = standingEl.value;
    state.standingTransform = { offsetX: 0, offsetY: 0, zoom: 1 };
    schedulePreview();
  };

  // アップロードボタン押下
  uploadOpenBtn.onclick = () => {
    const savedState = {
      monday: new Date(state.monday),
      rowIds: state.rows.map((r) => ({ s1: r.s1?.id ?? "", s2: r.s2?.id ?? "" })),
      comment: state.comment,
      standingFile: state.standingFile,
      standingTransform: { ...state.standingTransform },
    };
    openScheduleTableImageUploadModal({ schedules, savedState });
  };

  // プレビュー更新 (rAF で間引き)
  let rafId = 0;
  let renderSeq = 0;
  const schedulePreview = () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(async () => {
      const seq = ++renderSeq;
      try {
        await renderTable(canvas, state);
      } catch (e) {
        if (seq === renderSeq) console.error("[ScheduleTable] 描画エラー:", e);
      }
    });
  };

  const optionLabel = (s) => `${s.title}${s.time ? ` (${String(s.time).slice(0, 5)})` : ""}${s.active ? "" : " [非公開]"}`;

  let pendingRowIds = restoreState?.rowIds || null;

  // 週に応じて行UIを再構築 (対象日の上位2件を自動初期選択、または復元)
  const buildRows = () => {
    const end = addDays(state.monday, 6);
    weekLabel.textContent = `${fmtYmd(state.monday)} ~ ${fmtYmd(end)}`;
    weekDate.value = fmtYmd(state.monday);

    rowsEl.innerHTML = "";
    for (let i = 0; i < 7; i++) {
      const day = addDays(state.monday, i);
      const ymd = fmtYmd(day);
      const list = byDate.get(ymd) || [];

      let pick1 = list[0] || null;
      let pick2 = list[1] || null;
      if (pendingRowIds && pendingRowIds[i]) {
        const r1 = pendingRowIds[i].s1;
        const r2 = pendingRowIds[i].s2;
        pick1 = r1 === "" ? null : list.find((s) => String(s.id) === String(r1)) || null;
        pick2 = r2 === "" ? null : list.find((s) => String(s.id) === String(r2)) || null;
      }

      const optsHtml = (selId) =>
        `<option value="">未設定 / なし</option>` +
        list.map((s) => `<option value="${s.id}" ${String(selId) === String(s.id) ? "selected" : ""}>${esc(optionLabel(s))}</option>`).join("");

      state.rows[i].s1 = pick1;
      state.rows[i].s2 = pick2;

      const row = document.createElement("div");
      row.className = "admin-schedtbl-row";
      row.innerHTML = `
        <div class="admin-schedtbl-day">
          <span class="admin-schedtbl-day-name">${DAY_LABELS[i]}</span>
          <span class="admin-schedtbl-day-date">${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}</span>
        </div>
        <div class="admin-schedtbl-selects">
          <select class="admin-form-input" data-slot="s1" aria-label="${DAY_LABELS[i]}曜 スケジュール1">${optsHtml(pick1?.id)}</select>
          <select class="admin-form-input" data-slot="s2" aria-label="${DAY_LABELS[i]}曜 スケジュール2">${optsHtml(pick2?.id)}</select>
        </div>
      `;
      row.querySelectorAll("select").forEach((sel) => {
        sel.onchange = () => {
          const found = list.find((s) => String(s.id) === sel.value) || null;
          state.rows[i][sel.dataset.slot] = found;
          schedulePreview();
        };
      });
      rowsEl.appendChild(row);
    }
    pendingRowIds = null;
    schedulePreview();
  };

  const shiftWeek = (n) => {
    state.monday = addDays(state.monday, n * 7);
    buildRows();
  };

  wrap.querySelectorAll("[data-act]").forEach((btn) => {
    btn.onclick = () => {
      const act = btn.dataset.act;
      if (act === "prev") shiftWeek(-1);
      else if (act === "next") shiftWeek(1);
      else if (act === "today") {
        state.monday = getMonday(new Date());
        buildRows();
      }
    };
  });

  weekDate.onchange = () => {
    const d = parseYmd(weekDate.value);
    if (!d) return;
    state.monday = getMonday(d);
    buildRows();
  };

  commentEl.oninput = () => {
    state.comment = commentEl.value;
    schedulePreview();
  };

  dlBtn.onclick = () => {
    openStandingPositionAdjustModal({
      state,
      onUpdateMainPreview: () => schedulePreview(),
    });
  };

  buildRows();
}

const X_POST_DEFAULT_TEXT = "～今週のスケジュール～\n▼詳細はWebサイトで確認できます\nhttps://elisafoster.pages.dev/";

function saveCanvasAsPngSync(targetCanvas, mondayDate) {
  const dataUrl = targetCanvas.toDataURL("image/png");
  const binStr = atob(dataUrl.split(",")[1]);
  const len = binStr.length;
  const arr = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    arr[i] = binStr.charCodeAt(i);
  }
  const blob = new Blob([arr], { type: "image/png" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `schedule_${fmtYmd(mondayDate).replace(/-/g, "")}-${fmtYmd(addDays(mondayDate, 6)).replace(/-/g, "")}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

/**
 * 画像ダウンロードボタンタップ後に表示する「キャラクター立ち絵の表示位置調整」ダイアログ
 * ボタン: 「キャンセル」「画像保存」「Xに投稿」
 */
async function openStandingPositionAdjustModal({ state, onUpdateMainPreview }) {
  const prevTransform = {
    offsetX: state.standingTransform?.offsetX ?? 0,
    offsetY: state.standingTransform?.offsetY ?? 0,
    zoom: state.standingTransform?.zoom ?? 1,
  };

  const standingSrc = resolveScheduleImageUrl(state.standingFile || state.standingUrl);
  const standingImg = await loadImage(standingSrc);
  let containZoom = 1;
  if (standingImg && standingImg.width > 0 && standingImg.height > 0) {
    const coverScale = Math.max(STANDING_FRAME.w / standingImg.width, STANDING_FRAME.h / standingImg.height);
    const containScale = Math.min(STANDING_FRAME.w / standingImg.width, STANDING_FRAME.h / standingImg.height);
    containZoom = containScale / coverScale;
  }

  const backdrop = document.createElement("div");
  backdrop.className = "app-modal-backdrop";
  backdrop.style.zIndex = "2200";

  const container = document.createElement("div");
  container.className = "app-modal-container app-modal-container-lg";
  container.style.maxWidth = "960px";

  const header = document.createElement("div");
  header.className = "app-modal-header";
  header.innerHTML = `
    <h3 class="app-modal-title">キャラクター立ち絵の表示位置調整</h3>
    <button type="button" class="app-modal-close-btn" aria-label="閉じる">&times;</button>
  `;

  const body = document.createElement("div");
  body.className = "app-modal-body";
  body.innerHTML = `
    <div style="display: flex; flex-direction: column; gap: 14px;">
      <div class="crop-header" style="border-radius: 8px;">
        <div class="crop-header-title">
          <span>✥</span>
          <span>立ち絵の位置・サイズ調整</span>
        </div>
        <div class="crop-header-hint">プレビュー上をドラッグして立ち絵の位置を移動 / スライダーで拡大縮小</div>
      </div>

      <div class="admin-schedtbl-canvas-box" style="position: relative; user-select: none;">
        <canvas id="schedtbl-adjust-canvas" width="${CANVAS_W}" height="${CANVAS_H}" style="cursor: grab; touch-action: none;"></canvas>
      </div>

      <div class="crop-controls" style="border-radius: 8px;">
        <div class="crop-zoom-label">
          <span>🔍</span> <span>ズーム:</span>
        </div>
        <input type="range" id="schedtbl-adjust-zoom" class="crop-zoom-slider" min="0.2" max="3" step="0.01" value="${prevTransform.zoom}" />
        <button type="button" id="schedtbl-adjust-cover" class="crop-btn">枠にフィット</button>
        <button type="button" id="schedtbl-adjust-contain" class="crop-btn">全体表示</button>
        <button type="button" id="schedtbl-adjust-center" class="crop-btn">中央揃え</button>
      </div>
    </div>
  `;

  const footer = document.createElement("div");
  footer.className = "app-modal-footer";
  footer.style.cssText = "display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap;";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "app-btn app-btn-secondary";
  cancelBtn.textContent = "キャンセル";

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "app-btn app-btn-primary";
  saveBtn.textContent = "画像保存";

  const xPostBtn = document.createElement("button");
  xPostBtn.type = "button";
  xPostBtn.className = "app-btn";
  xPostBtn.style.cssText =
    "background: #0f172a; color: #f8fafc; border: 1px solid #38bdf8; font-weight: 700; padding: 10px 18px; border-radius: var(--radius-md); cursor: pointer;";
  xPostBtn.textContent = "Xに投稿";

  footer.appendChild(cancelBtn);
  footer.appendChild(saveBtn);
  footer.appendChild(xPostBtn);

  container.appendChild(header);
  container.appendChild(body);
  container.appendChild(footer);
  backdrop.appendChild(container);
  document.body.appendChild(backdrop);

  requestAnimationFrame(() => backdrop.classList.add("is-open"));

  const adjCanvas = body.querySelector("#schedtbl-adjust-canvas");
  const zoomSlider = body.querySelector("#schedtbl-adjust-zoom");
  const coverBtn = body.querySelector("#schedtbl-adjust-cover");
  const containBtn = body.querySelector("#schedtbl-adjust-contain");
  const centerBtn = body.querySelector("#schedtbl-adjust-center");
  const closeXBtn = header.querySelector(".app-modal-close-btn");

  let rafId = 0;
  const requestDraw = () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(async () => {
      await renderTable(adjCanvas, state);
      if (onUpdateMainPreview) onUpdateMainPreview();
    });
  };

  await renderTable(adjCanvas, state);

  // ドラッグ移動制御
  let isDragging = false;
  let startClientX = 0;
  let startClientY = 0;
  let startOffsetX = 0;
  let startOffsetY = 0;

  const onDragStart = (clientX, clientY) => {
    isDragging = true;
    startClientX = clientX;
    startClientY = clientY;
    startOffsetX = state.standingTransform.offsetX || 0;
    startOffsetY = state.standingTransform.offsetY || 0;
    adjCanvas.style.cursor = "grabbing";
  };

  const onDragMove = (clientX, clientY) => {
    if (!isDragging) return;
    const rect = adjCanvas.getBoundingClientRect();
    const factorX = CANVAS_W / (rect.width || CANVAS_W);
    const factorY = CANVAS_H / (rect.height || CANVAS_H);
    state.standingTransform.offsetX = startOffsetX + (clientX - startClientX) * factorX;
    state.standingTransform.offsetY = startOffsetY + (clientY - startClientY) * factorY;
    requestDraw();
  };

  const onDragEnd = () => {
    if (!isDragging) return;
    isDragging = false;
    adjCanvas.style.cursor = "grab";
  };

  adjCanvas.addEventListener("mousedown", (e) => {
    e.preventDefault();
    onDragStart(e.clientX, e.clientY);
  });
  const handleMouseMove = (e) => {
    if (isDragging) onDragMove(e.clientX, e.clientY);
  };
  const handleMouseUp = () => {
    if (isDragging) onDragEnd();
  };
  window.addEventListener("mousemove", handleMouseMove);
  window.addEventListener("mouseup", handleMouseUp);

  adjCanvas.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 1) {
        e.preventDefault();
        onDragStart(e.touches[0].clientX, e.touches[0].clientY);
      }
    },
    { passive: false }
  );
  const handleTouchMove = (e) => {
    if (isDragging && e.touches.length === 1) {
      e.preventDefault();
      onDragMove(e.touches[0].clientX, e.touches[0].clientY);
    }
  };
  const handleTouchEnd = () => {
    if (isDragging) onDragEnd();
  };
  window.addEventListener("touchmove", handleTouchMove, { passive: false });
  window.addEventListener("touchend", handleTouchEnd);

  adjCanvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.05 : 0.95;
      const minZ = parseFloat(zoomSlider.min);
      const maxZ = parseFloat(zoomSlider.max);
      const nextZoom = Math.max(minZ, Math.min(maxZ, (state.standingTransform.zoom || 1) * factor));
      state.standingTransform.zoom = nextZoom;
      zoomSlider.value = String(nextZoom);
      requestDraw();
    },
    { passive: false }
  );

  zoomSlider.oninput = () => {
    state.standingTransform.zoom = parseFloat(zoomSlider.value) || 1;
    requestDraw();
  };

  coverBtn.onclick = () => {
    state.standingTransform = { offsetX: 0, offsetY: 0, zoom: 1 };
    zoomSlider.value = "1";
    requestDraw();
  };

  containBtn.onclick = () => {
    state.standingTransform = { offsetX: 0, offsetY: 0, zoom: containZoom };
    zoomSlider.value = String(containZoom);
    requestDraw();
  };

  centerBtn.onclick = () => {
    state.standingTransform.offsetX = 0;
    state.standingTransform.offsetY = 0;
    requestDraw();
  };

  const closeDialog = () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener("mousemove", handleMouseMove);
    window.removeEventListener("mouseup", handleMouseUp);
    window.removeEventListener("touchmove", handleTouchMove);
    window.removeEventListener("touchend", handleTouchEnd);
    backdrop.remove();
  };

  const handleCancel = () => {
    state.standingTransform = { ...prevTransform };
    if (onUpdateMainPreview) onUpdateMainPreview();
    closeDialog();
  };

  cancelBtn.onclick = handleCancel;
  closeXBtn.onclick = handleCancel;
  backdrop.onclick = (e) => {
    if (e.target === backdrop) handleCancel();
  };

  // 画像保存ボタン
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      await renderTable(adjCanvas, state);
      saveCanvasAsPngSync(adjCanvas, state.monday);
      Toast.success("スケジュール表画像を保存しました");
      closeDialog();
    } catch (e) {
      console.error("[ScheduleTable] save error:", e);
      Toast.error("画像の保存に失敗しました。");
      saveBtn.disabled = false;
    }
  };

  // Xに投稿ボタン (画像保存を行ったうえでXのポスト画面を開く)
  xPostBtn.onclick = () => {
    try {
      saveCanvasAsPngSync(adjCanvas, state.monday);
      const intentUrl = `https://x.com/intent/post?text=${encodeURIComponent(X_POST_DEFAULT_TEXT)}`;
      window.open(intentUrl, "_blank", "noopener,noreferrer");
      Toast.success("スケジュール表画像を保存し、Xの投稿画面を開きました");
      closeDialog();
    } catch (e) {
      console.error("[ScheduleTable] X post error:", e);
      Toast.error("画像の保存またはX投稿画面の起動に失敗しました。");
    }
  };
}
