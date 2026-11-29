/**
 * スケジュール表画像生成モーダル (クライアントサイド Canvas 合成)
 *
 * レイヤー順 (奥 → 手前):
 *   1. キャラクター立ち絵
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
// 添付レイアウト画像 (1024x576) を 1920x1080 に換算した値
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
const DAY_ICON_X = 96;
const DAY_ICON_DY = 45;
const COMMENT_RECT = { x: 1178, y: 892, w: 731, h: 180 };
const STANDING_BOX = { cx: 1543, bottom: 858, h: 820 };

const FONT_FAMILY = '"Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, sans-serif';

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

  const [bg, frameLarge, frameSmall, frameHoliday, commentImg, dateImg, standing, ...dayImgs] = await Promise.all([
    loadImage(IMG_PATHS.background),
    loadImage(IMG_PATHS.large),
    loadImage(IMG_PATHS.small),
    loadImage(IMG_PATHS.holiday),
    loadImage(IMG_PATHS.comment),
    loadImage(IMG_PATHS.date),
    loadImage(state.standingUrl),
    ...DAY_FILES.map((f) => loadImage(`${TABLE_DIR}/${f}.png`)),
  ]);

  // 1. 立ち絵 (最背面)
  if (standing) {
    const h = STANDING_BOX.h;
    const w = (standing.width / standing.height) * h;
    ctx.drawImage(standing, STANDING_BOX.cx - w / 2, STANDING_BOX.bottom - h, w, h);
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
    const day = addDays(state.monday, i);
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
    ctx.font = `900 21px ${FONT_FAMILY}`;
    const dateStyle = { fill: "#6b4a1e", stroke: "#fff8e6", lineWidth: 3 };
    ctx.textAlign = "right";
    drawOutlinedText(ctx, String(day.getMonth() + 1), cx - 7, cy + 12, dateStyle);
    ctx.textAlign = "left";
    drawOutlinedText(ctx, String(day.getDate()), cx + 5, cy + 28, dateStyle);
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
 * モーダルを開く
 * @param {Object} opts
 * @param {Array} opts.schedules - スケジュールレコード一覧
 * @param {Array} opts.visuals - 立ち絵 (visual) レコード一覧
 */
export async function openScheduleTableGenerator({ schedules = [], visuals = [] } = {}) {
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

  // 立ち絵候補
  const standingList = (Array.isArray(visuals) ? visuals : [])
    .filter((v) => v && v.visual)
    .sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0))
    .map((v) => ({
      id: String(v.id),
      name: v.costumeName || `立ち絵 #${v.id}`,
      url: api.resolveAssetUrl(String(v.visual), "visual/standing"),
    }));

  const state = {
    monday: getMonday(new Date()),
    rows: Array.from({ length: 7 }, () => ({ s1: null, s2: null })),
    comment: "",
    standingUrl: standingList[0]?.url || "assets/visual/standing/sample.png",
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
        <textarea class="admin-form-input" id="schedtbl-comment" rows="3" placeholder="例: #ELISA配信 / 予定は変更になる場合があります"></textarea>
      </div>

      <div class="admin-form-group">
        <label class="admin-form-label">キャラクター立ち絵</label>
        <select class="admin-form-input" id="schedtbl-standing"></select>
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
  dlBtn.textContent = "📥 画像をダウンロード（PNG）";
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
  const canvas = $("#schedtbl-canvas");

  // 立ち絵セレクト
  if (standingList.length === 0) {
    standingEl.innerHTML = `<option value="${esc(state.standingUrl)}">サンプル立ち絵</option>`;
  } else {
    standingEl.innerHTML = standingList
      .map((s) => `<option value="${esc(s.url)}">${esc(s.name)} (ID: ${esc(s.id)})</option>`)
      .join("");
  }
  standingEl.onchange = () => {
    state.standingUrl = standingEl.value;
    schedulePreview();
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

  // 週に応じて行UIを再構築 (対象日の上位2件を自動初期選択)
  const buildRows = () => {
    const end = addDays(state.monday, 6);
    weekLabel.textContent = `${fmtYmd(state.monday)} ~ ${fmtYmd(end)}`;
    weekDate.value = fmtYmd(state.monday);

    rowsEl.innerHTML = "";
    for (let i = 0; i < 7; i++) {
      const day = addDays(state.monday, i);
      const ymd = fmtYmd(day);
      const list = byDate.get(ymd) || [];
      const optsHtml = (selId) =>
        `<option value="">未設定 / なし</option>` +
        list.map((s) => `<option value="${s.id}" ${String(selId) === String(s.id) ? "selected" : ""}>${esc(optionLabel(s))}</option>`).join("");

      state.rows[i].s1 = list[0] || null;
      state.rows[i].s2 = list[1] || null;

      const row = document.createElement("div");
      row.className = "admin-schedtbl-row";
      row.innerHTML = `
        <div class="admin-schedtbl-day">
          <span class="admin-schedtbl-day-name">${DAY_LABELS[i]}</span>
          <span class="admin-schedtbl-day-date">${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}</span>
        </div>
        <div class="admin-schedtbl-selects">
          <select class="admin-form-input" data-slot="s1" aria-label="${DAY_LABELS[i]}曜 スケジュール1">${optsHtml(list[0]?.id)}</select>
          <select class="admin-form-input" data-slot="s2" aria-label="${DAY_LABELS[i]}曜 スケジュール2">${optsHtml(list[1]?.id)}</select>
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

  dlBtn.onclick = async () => {
    dlBtn.disabled = true;
    try {
      await renderTable(canvas, state);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("画像の生成に失敗しました");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `schedule_${fmtYmd(state.monday).replace(/-/g, "")}-${fmtYmd(addDays(state.monday, 6)).replace(/-/g, "")}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      Toast.success("スケジュール表画像をダウンロードしました");
    } catch (e) {
      console.error("[ScheduleTable] download error:", e);
      Toast.error(
        "ダウンロードに失敗しました。外部URLの立ち絵はブラウザの制限で保存できない場合があります。立ち絵をライブラリの画像に変更してお試しください。"
      );
    } finally {
      dlBtn.disabled = false;
    }
  };

  buildRows();
}
