const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const crypto = require("crypto");
const db = require("./db");

const router = express.Router();

const studioUploadsDir = path.join(__dirname, "public", "uploads", "studio");
fs.mkdirSync(studioUploadsDir, { recursive: true });

const DEFAULT_STATE = {
  pages: {},
  globalCss: "",
  globalJs: ""
};

const DEFAULT_APK_CONTROL = {
  reloadToken: 0,
  targetUrl: "",
  openExternalUrl: "",
  fullscreen: false,
  orientation: "unspecified", // "unspecified" | "landscape" | "portrait" | "sensor"
  allowZoom: true,
  injectedCss: "",
  injectedJs: "",
  maintenance: {
    active: false,
    title: "Manutenção em andamento",
    message: "O aplicativo está passando por ajustes no momento."
  }
};

function sanitizeApkControl(input) {
  const src = input && typeof input === "object" ? input : {};
  const maint = src.maintenance && typeof src.maintenance === "object" ? src.maintenance : {};
  const allowedOrientations = new Set(["unspecified", "landscape", "portrait", "sensor"]);
  const ori = String(src.orientation || "unspecified").toLowerCase();
  return {
    reloadToken: Number.isFinite(Number(src.reloadToken)) ? Number(src.reloadToken) : 0,
    targetUrl: typeof src.targetUrl === "string" ? src.targetUrl.trim().slice(0, 500) : "",
    openExternalUrl: typeof src.openExternalUrl === "string" ? src.openExternalUrl.trim().slice(0, 500) : "",
    fullscreen: Boolean(src.fullscreen),
    orientation: allowedOrientations.has(ori) ? ori : "unspecified",
    allowZoom: src.allowZoom === undefined ? true : Boolean(src.allowZoom),
    injectedCss: typeof src.injectedCss === "string" ? src.injectedCss.slice(0, 20000) : "",
    injectedJs: typeof src.injectedJs === "string" ? src.injectedJs.slice(0, 20000) : "",
    maintenance: {
      active: Boolean(maint.active),
      title: typeof maint.title === "string" ? maint.title.slice(0, 120) : DEFAULT_APK_CONTROL.maintenance.title,
      message: typeof maint.message === "string" ? maint.message.slice(0, 400) : DEFAULT_APK_CONTROL.maintenance.message
    }
  };
}

async function getApkControl() {
  try {
    const row = await db.prepare("SELECT payload, updated_at FROM apk_control_state WHERE id = 1").get();
    if (!row) return { ...DEFAULT_APK_CONTROL, updated_at: null };
    const parsed = JSON.parse(row.payload);
    return { ...sanitizeApkControl(parsed), updated_at: row.updated_at };
  } catch {
    return { ...DEFAULT_APK_CONTROL, updated_at: null };
  }
}

async function saveApkControl(nextControl) {
  const clean = sanitizeApkControl(nextControl);
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO apk_control_state (id, payload, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      payload = excluded.payload,
      updated_at = excluded.updated_at
  `).run(JSON.stringify(clean), now);
  return { ...clean, updated_at: now };
}

const SERVE_BAD_JS = /\blocation\s*\.\s*(reload|replace|assign)\s*\(|\blocation\s*(\.\s*href)?\s*=[^=]|setInterval\s*\([^)]*reload|while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\)|(body|documentElement)\s*\.\s*(innerHTML|outerHTML)\s*=|document\.write\s*\(/i;
const SERVE_CRIT_RE = /(mg-studio|mgs-|^html$|^body$|^\*$)/i;
const SERVE_HIDE_RE = /(display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|pointer-events\s*:\s*none|font-size\s*:\s*0(?![.\d])|height\s*:\s*0(?![.\d])|width\s*:\s*0(?![.\d])|left\s*:\s*-\d{3,}|top\s*:\s*-\d{3,}|scale\(\s*0\s*\))/i;

function guardStudioState(state) {
  const out = { ...(state || {}) };
  const js = String(out.globalJs || "");
  if (js && SERVE_BAD_JS.test(js)) out.globalJs = "";
  const css = String(out.globalCss || "");
  if (css) {
    out.globalCss = css.replace(/[^{}]+\{[^{}]*\}/g, (rule) => {
      const i = rule.indexOf("{");
      if (!SERVE_HIDE_RE.test(rule.slice(i + 1))) return rule;
      const bad = rule.slice(0, i).split(",").some((sel) => SERVE_CRIT_RE.test(sel.trim()));
      return bad ? "" : rule;
    });
  }
  return out;
}

async function getStudioState() {
  const row = await db.prepare("SELECT payload, updated_at FROM site_studio_state WHERE id = 1").get();
  if (!row) return { ...DEFAULT_STATE, updated_at: null };
  try {
    const parsed = JSON.parse(row.payload);
    return {
      pages: parsed.pages && typeof parsed.pages === "object" ? parsed.pages : {},
      globalCss: typeof parsed.globalCss === "string" ? parsed.globalCss : "",
      globalJs: typeof parsed.globalJs === "string" ? parsed.globalJs : "",
      updated_at: row.updated_at
    };
  } catch {
    return { ...DEFAULT_STATE, updated_at: row.updated_at };
  }
}

async function pushStudioHistory(currentState, note = "snapshot") {
  try {
    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO site_studio_history (payload, note, created_at) VALUES (?, ?, ?)"
    ).run(JSON.stringify({
      pages: currentState.pages || {},
      globalCss: currentState.globalCss || "",
      globalJs: currentState.globalJs || ""
    }), String(note).slice(0, 120), now);

    await db.prepare(`
      DELETE FROM site_studio_history
      WHERE id NOT IN (
        SELECT id FROM site_studio_history ORDER BY id DESC LIMIT 20
      )
    `).run();
  } catch {}
}

async function saveStudioState(nextState, note = "update") {
  const prev = await getStudioState();
  await pushStudioHistory(prev, note);

  const clean = {
    pages: nextState && typeof nextState.pages === "object" ? nextState.pages : {},
    globalCss: nextState && typeof nextState.globalCss === "string" ? nextState.globalCss : "",
    globalJs: nextState && typeof nextState.globalJs === "string" ? nextState.globalJs : ""
  };
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO site_studio_state (id, payload, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      payload = excluded.payload,
      updated_at = excluded.updated_at
  `).run(JSON.stringify(clean), now);
  return { ...clean, updated_at: now };
}

async function rollbackStudioState() {
  const last = await db.prepare(
    "SELECT id, payload FROM site_studio_history ORDER BY id DESC LIMIT 1"
  ).get();
  if (!last) return null;
  const parsed = JSON.parse(last.payload);
  const now = new Date().toISOString();
  const clean = {
    pages: parsed.pages && typeof parsed.pages === "object" ? parsed.pages : {},
    globalCss: typeof parsed.globalCss === "string" ? parsed.globalCss : "",
    globalJs: typeof parsed.globalJs === "string" ? parsed.globalJs : ""
  };
  await db.prepare(`
    INSERT INTO site_studio_state (id, payload, updated_at)
    VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      payload = excluded.payload,
      updated_at = excluded.updated_at
  `).run(JSON.stringify(clean), now);
  await db.prepare("DELETE FROM site_studio_history WHERE id = ?").run(last.id);
  return { ...clean, updated_at: now };
}

function isCreatorAccount(user) {
  if (!user) return false;
  const roleOk = String(user.role || "").toLowerCase() === "owner";
  const nickOk = String(user.nickname || "").trim().toUpperCase() === "MAGUINHO CHEATS";
  return roleOk && nickOk;
}

function requireCreator(req, res, next) {
  if (!req.user || !isCreatorAccount(req.user)) {
    return res.status(403).json({ error: "Acesso exclusivo da conta MAGUINHO CHEATS." });
  }
  next();
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, studioUploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || ".png").toLowerCase();
    const safeExt = /^\.[a-z0-9]{2,5}$/.test(ext) ? ext : ".png";
    cb(null, `${Date.now()}_${crypto.randomBytes(4).toString("hex")}${safeExt}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(png|jpeg|jpg|webp|gif|svg\+xml)$/i.test(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Envie apenas imagens (PNG, JPG, WebP, GIF ou SVG)."));
    }
  }
});

async function getModerationSnapshot() {
  let logs = [];
  let mutedUsers = [];
  let blockedIps = [];
  let recentMessages = [];
  try {
    logs = await db.prepare(
      "SELECT id, nickname, ip, kind, category, detail, created_at FROM moderation_logs ORDER BY id DESC LIMIT 15"
    ).all();
  } catch {}
  try {
    mutedUsers = await db.prepare(
      "SELECT id, nickname, role, chat_warnings, chat_muted_until, banned FROM users WHERE chat_muted_until IS NOT NULL OR banned = 1 OR chat_warnings > 0"
    ).all();
  } catch {}
  try {
    blockedIps = await db.prepare(
      "SELECT ip, reason, blocked_until FROM blocked_ips"
    ).all();
  } catch {}
  try {
    recentMessages = await db.prepare(
      "SELECT id, user_id, text, at FROM chat_messages ORDER BY id DESC LIMIT 15"
    ).all();
  } catch {}
  return { logs, mutedUsers, blockedIps, recentMessages };
}

router.get("/apk/control", async (req, res, next) => {
  try {
    const control = await getApkControl();
    res.json({ ok: true, control });
  } catch (e) {
    next(e);
  }
});

router.post("/apk/control", requireCreator, async (req, res, next) => {
  try {
    const current = await getApkControl();
    const incoming = req.body && req.body.control ? req.body.control : (req.body || {});
    const merged = {
      ...current,
      ...incoming,
      maintenance: {
        ...current.maintenance,
        ...(incoming.maintenance && typeof incoming.maintenance === "object" ? incoming.maintenance : {})
      }
    };
    if (incoming.forceReload) {
      merged.reloadToken = Number(current.reloadToken || 0) + 1;
    }
    const saved = await saveApkControl(merged);
    res.json({ ok: true, control: saved });
  } catch (e) {
    next(e);
  }
});

router.get("/studio/state", async (req, res, next) => {
  try {
    const state = guardStudioState(await getStudioState());
    const canEdit = isCreatorAccount(req.user);
    res.json({ state, canEdit });
  } catch (e) {
    next(e);
  }
});

router.post("/studio/save", requireCreator, async (req, res, next) => {
  try {
    const body = req.body || {};
    const saved = await saveStudioState(guardStudioState(body.state || body), body.note || "manual-save");
    res.json({ ok: true, state: saved });
  } catch (e) {
    next(e);
  }
});

router.post("/studio/rollback", requireCreator, async (req, res, next) => {
  try {
    const restored = await rollbackStudioState();
    if (!restored) {
      return res.status(404).json({ error: "Não há versão anterior no histórico para restaurar." });
    }
    res.json({ ok: true, state: restored });
  } catch (e) {
    next(e);
  }
});

router.post("/studio/upload", requireCreator, upload.single("file"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "Nenhum arquivo selecionado." });
  }
  res.json({
    ok: true,
    url: `/uploads/studio/${req.file.filename}`
  });
});

router.get("/studio/assets", requireCreator, (req, res) => {
  const files = fs.readdirSync(studioUploadsDir)
    .filter((f) => /\.(png|jpe?g|webp|gif|svg)$/i.test(f))
    .map((f) => ({
      name: f,
      url: `/uploads/studio/${f}`,
      mtime: fs.statSync(path.join(studioUploadsDir, f)).mtimeMs
    }))
    .sort((a, b) => b.mtime - a.mtime);
  res.json({ assets: files });
});

router.get("/studio/users", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().toLowerCase();
    let rows = await db.prepare(
      "SELECT id, nickname, role, bio, avatar, created_at FROM users WHERE banned = 0 ORDER BY created_at DESC LIMIT 50"
    ).all();
    if (q) {
      rows = rows.filter((u) =>
        String(u.nickname || "").toLowerCase().includes(q) ||
        String(u.id || "").toLowerCase().includes(q)
      );
    }
    res.json({ users: rows });
  } catch {
    res.json({ users: [] });
  }
});

router.get("/studio/mod-summary", requireCreator, async (req, res, next) => {
  try {
    const snap = await getModerationSnapshot();
    res.json({
      logs: snap.logs,
      mutedUsers: snap.mutedUsers,
      blockedIps: snap.blockedIps
    });
  } catch (e) {
    next(e);
  }
});

function isChatModerationRequest(prompt, contextInfo) {
  const p = String(prompt || "").toLowerCase();
  const page = String((contextInfo && contextInfo.page) || "").toLowerCase();
  if (page.includes("chat")) return true;
  return /\b(modera[cç][aã]o|moderador|chat|mensagem|mensagens|aviso|mute|mutar|ban|banir|xingamento|ofensa|spam|log|logs)\b/.test(p);
}

async function applyComplexAiPlan(parsed, currentStudio, currentApk) {
  const nextStudio = {
    pages: JSON.parse(JSON.stringify(currentStudio.pages || {})),
    globalCss: String(currentStudio.globalCss || ""),
    globalJs: String(currentStudio.globalJs || "")
  };
  let studioChanged = false;

  const nextApk = sanitizeApkControl(currentApk);
  let apkChanged = false;

  const PROTECTED_RE = /(mg-studio|mgs-|nav|bottom|tabbar|footer|header|menu|login|entrar|senha|password|chat|input|textarea|form|submit|^html$|^body$)/i;
  const HIDE_RE = /(display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])|pointer-events\s*:\s*none|font-size\s*:\s*0(?![.\d])|height\s*:\s*0(?![.\d])|width\s*:\s*0(?![.\d])|left\s*:\s*-\d{3,}|top\s*:\s*-\d{3,}|scale\(\s*0\s*\))/i;
  const isDestructiveCss = (css) => {
    const s = String(css || "");
    if (!s.trim()) return true;
    if (/\*\s*\{[^}]*display\s*:\s*none/i.test(s)) return true;
    if (/(svg|i|img|\.icon|\[class\*="icon"\])[^}]*\{[^}]*(display\s*:\s*none|opacity\s*:\s*0|visibility\s*:\s*hidden)/i.test(s)) return true;
    const rules = s.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+\{[^{}]*\}/g) || [];
    for (const rule of rules) {
      const i = rule.indexOf("{");
      const body = rule.slice(i + 1);
      if (!HIDE_RE.test(body)) continue;
      if (rule.slice(0, i).split(",").some((sel) => PROTECTED_RE.test(sel.trim()))) return true;
    }
    return false;
  };
  const isDestructiveJs = (js) => {
    const s = String(js || "");
    if (!s.trim()) return true;
    if (/\blocation\s*\.\s*(reload|replace|assign)\s*\(|\blocation\s*(\.\s*href)?\s*=[^=]|setInterval\s*\([^)]*reload|while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\)/i.test(s)) return true;
    if (/(body|documentElement)\s*\.\s*(innerHTML|outerHTML)\s*=|document\.write\s*\(|(local|session)Storage\s*\.\s*clear|\.remove\s*\(\s*\)|removeChild\s*\(|replaceChildren\s*\(/i.test(s)) return true;
    return false;
  };

  if (parsed && parsed.sitePatch && typeof parsed.sitePatch === "object") {
    if (typeof parsed.sitePatch.appendCss === "string" && parsed.sitePatch.appendCss.trim()) {
      const cssToAdd = parsed.sitePatch.appendCss.trim();
      if (!isDestructiveCss(cssToAdd)) {
        nextStudio.globalCss = `${nextStudio.globalCss}\n/* ai-patch */\n${cssToAdd}`.trim();
        studioChanged = true;
      }
    }
    // Só aceita replaceCss se for não-vazio e não-destrutivo
    if (typeof parsed.sitePatch.replaceCss === "string" && parsed.sitePatch.replaceCss.trim()) {
      const cssToReplace = parsed.sitePatch.replaceCss.trim();
      if (!isDestructiveCss(cssToReplace)) {
        nextStudio.globalCss = cssToReplace;
        studioChanged = true;
      }
    }
    if (typeof parsed.sitePatch.appendJs === "string" && parsed.sitePatch.appendJs.trim()) {
      const jsToAdd = parsed.sitePatch.appendJs.trim();
      if (!isDestructiveJs(jsToAdd)) {
        nextStudio.globalJs = `${nextStudio.globalJs}\n/* ai-patch */\n${jsToAdd}`.trim();
        studioChanged = true;
      }
    }
    // Só aceita replaceJs se for não-vazio e não-destrutivo
    if (typeof parsed.sitePatch.replaceJs === "string" && parsed.sitePatch.replaceJs.trim()) {
      const jsToReplace = parsed.sitePatch.replaceJs.trim();
      if (!isDestructiveJs(jsToReplace)) {
        nextStudio.globalJs = jsToReplace;
        studioChanged = true;
      }
    }
    if (parsed.sitePatch.pages && typeof parsed.sitePatch.pages === "object" && !Array.isArray(parsed.sitePatch.pages)) {
      for (const [pageKey, pageVal] of Object.entries(parsed.sitePatch.pages)) {
        if (!pageVal || typeof pageVal !== "object") continue;
        // Impede sobrescrever pageVal com objeto vazio apagando patches anteriores
        const prevPage = nextStudio.pages[pageKey] && typeof nextStudio.pages[pageKey] === "object"
          ? nextStudio.pages[pageKey]
          : {};
        const mergedPatches = {
          ...(prevPage.patches && typeof prevPage.patches === "object" ? prevPage.patches : {}),
          ...(pageVal.patches && typeof pageVal.patches === "object" ? pageVal.patches : {})
        };
        nextStudio.pages[pageKey] = {
          ...prevPage,
          ...pageVal,
          patches: mergedPatches
        };
        studioChanged = true;
      }
    }
  }

  if (parsed && parsed.apkControl && typeof parsed.apkControl === "object") {
    const c = parsed.apkControl;
    if (typeof c.targetUrl === "string" && c.targetUrl.trim()) { nextApk.targetUrl = c.targetUrl.trim().slice(0, 500); apkChanged = true; }
    if (typeof c.openExternalUrl === "string" && c.openExternalUrl.trim()) { nextApk.openExternalUrl = c.openExternalUrl.trim().slice(0, 500); apkChanged = true; }
    if (typeof c.fullscreen === "boolean") { nextApk.fullscreen = c.fullscreen; apkChanged = true; }
    if (typeof c.orientation === "string") {
      const ori = c.orientation.toLowerCase();
      if (["unspecified", "landscape", "portrait", "sensor"].includes(ori)) {
        nextApk.orientation = ori;
        apkChanged = true;
      }
    }
    if (typeof c.allowZoom === "boolean") { nextApk.allowZoom = c.allowZoom; apkChanged = true; }
    if (typeof c.appendInjectedCss === "string" && c.appendInjectedCss.trim() && !isDestructiveCss(c.appendInjectedCss)) {
      nextApk.injectedCss = `${nextApk.injectedCss}\n${c.appendInjectedCss}`.trim().slice(0, 20000);
      apkChanged = true;
    }
    if (typeof c.appendInjectedJs === "string" && c.appendInjectedJs.trim() && !isDestructiveJs(c.appendInjectedJs)) {
      nextApk.injectedJs = `${nextApk.injectedJs}\n${c.appendInjectedJs}`.trim().slice(0, 20000);
      apkChanged = true;
    }
    if (c.maintenance && typeof c.maintenance === "object") {
      nextApk.maintenance = {
        ...nextApk.maintenance,
        ...(typeof c.maintenance.active === "boolean" ? { active: c.maintenance.active } : {}),
        ...(typeof c.maintenance.title === "string" ? { title: c.maintenance.title.slice(0, 120) } : {}),
        ...(typeof c.maintenance.message === "string" ? { message: c.maintenance.message.slice(0, 400) } : {})
      };
      apkChanged = true;
    }
    if (c.forceReload) {
      nextApk.reloadToken = Number(nextApk.reloadToken || 0) + 1;
      apkChanged = true;
    }
  }

  if (studioChanged) {
    await saveStudioState(nextStudio, "ai-complex-command");
  }
  if (apkChanged) {
    await saveApkControl(nextApk);
  }

  return { studioChanged, apkChanged, nextStudio, nextApk };
}

function getFullSiteMap(dir) {
  const fs = require("fs");
  const path = require("path");
  const root = dir || path.join(__dirname, "public");
  const strip = (h) => String(h).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 20);
  const uniq = (a, n) => Array.from(new Set(a)).slice(0, n);
  const vars = {};
  const pages = [];
  let files = [];
  try { files = fs.readdirSync(root).filter((f) => /\.(html|css)$/i.test(f)).sort(); } catch (e) { return "indisponível"; }
  for (const f of files) {
    let src = "";
    try { src = fs.readFileSync(path.join(root, f), "utf8"); } catch (e) { continue; }
    let m;
    const vre = /(--[\w-]+)\s*:\s*([^;}\n]{1,40})/g;
    while ((m = vre.exec(src)) && Object.keys(vars).length < 40) vars[m[1]] = m[2].trim();
    if (!/\.html$/i.test(f)) continue;
    const body = src.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
    const ids = [], cls = [], tit = [];
    const ire = /\sid="([\w-]+)"/g;
    while ((m = ire.exec(body))) ids.push("#" + m[1]);
    const cre = /\sclass="([^"]+)"/g;
    while ((m = cre.exec(body))) m[1].trim().split(/\s+/).forEach((c) => { if (/^[\w-]+$/.test(c)) cls.push("." + c); });
    const tre = /<(h1|h2|h3|button)[^>]*>([\s\S]*?)<\/\1>/gi;
    while ((m = tre.exec(body))) { const t = strip(m[2]); if (t) tit.push(m[1].toLowerCase() + "=" + t); }
    pages.push("/" + f + " ids:" + uniq(ids, 25).join(",") + " classes:" + uniq(cls, 25).join(",") + " textos:" + uniq(tit, 10).join("|"));
  }
  return (JSON.stringify({ variaveis: vars }) + "\n" + pages.join("\n")).slice(0, 5000);
}

async function queryGeminiAi(prompt, contextInfo, chatOnly) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY não definida");

  const currentStudio = chatOnly ? null : await getStudioState();
  const currentApk = chatOnly ? null : await getApkControl();
  const modSnap = chatOnly ? await getModerationSnapshot() : null;

  const systemInstruction = chatOnly
    ? `Você é a IA moderadora APENAS do chat do site "lojinha FF" do criador MAGUINHO CHEATS.
REGRAS ESTRITAS:
1. NUNCA altere o visual do site, NUNCA adicione banners, avisos, popups ou elementos na tela, e NUNCA retorne ações do tipo "patch", "add", "css" ou "js".
2. Responda SEMPRE com um único JSON válido neste formato:
{
  "reply": "análise ou resposta direta em pt-BR sobre moderação do chat ou conversa",
  "actions": []
}
3. Avalie mensagens, riscos, avisos/mutes/bans e logs do chat de forma objetiva e útil para o dono.
Resumo atual do chat e moderação: ${JSON.stringify(modSnap).slice(0, 2200)}`
    : `Você é a IA arquiteta e controladora avançada do site "lojinha FF" e do aplicativo Android (WebView APK) do criador MAGUINHO CHEATS.
Você consegue executar comandos complexos e multi-etapa que alteram o código/estilo/scripts do site e controlam remotamente o APK.
Responda SEMPRE com um único JSON válido neste formato:
{
  "reply": "resumo claro do que foi planejado e aplicado em pt-BR",
  "actions": [
    { "type": "feature", "feature": "social_profile_and_instagram" },
    { "type": "patch", "selector": "seletor css", "text": "novo texto", "html": "html opcional", "iconUrl": "url opcional", "styles": { "color": "#ff6a00" }, "hidden": false },
    { "type": "add", "position": "prepend-body|append-body|before|after|inside", "anchorSelector": "", "html": "<div>...</div>" },
    { "type": "css", "css": "css global" },
    { "type": "js", "js": "js global" }
  ],
  "sitePatch": {
    "appendCss": "opcional: CSS para anexar ao globalCss persistente",
    "appendJs": "opcional: JS para anexar ao globalJs persistente",
    "pages": {}
  },
  "apkControl": {
    "targetUrl": "opcional: URL ou caminho para o APK carregar",
    "openExternalUrl": "opcional: link externo para abrir",
    "fullscreen": true,
    "orientation": "unspecified|landscape|portrait|sensor",
    "allowZoom": true,
    "appendInjectedCss": "opcional: CSS injetado no WebView do APK",
    "appendInjectedJs": "opcional: JS injetado no WebView do APK",
    "maintenance": { "active": false, "title": "", "message": "" },
    "forceReload": false
  }
}
Regras:
- Decomponha pedidos complexos em várias etapas coerentes (visual/CSS, comportamento/JS, elementos da página e controle do APK).
- Só inclua "sitePatch" ou "apkControl" quando o usuário pedir alteração real no site ou controle do APK.
- Para conversa normal ou dúvida sem alteração, deixe "actions": [] e omita "sitePatch"/"apkControl".
Estado atual do site (resumo): ${JSON.stringify({ hasCss: Boolean(currentStudio?.globalCss), hasJs: Boolean(currentStudio?.globalJs), pagesCount: Object.keys(currentStudio?.pages || {}).length })}
Estado atual do APK: ${JSON.stringify(currentApk).slice(0, 900)}
Contexto adicional (siteMap = variáveis CSS e seletores REAIS do site; use esses nomes e não invente): ${JSON.stringify(contextInfo).slice(0, 6000)}
MAPA COMPLETO DO SITE (todas as páginas: variáveis CSS, ids, classes e textos reais; use esses nomes): ${getFullSiteMap()}
REGRAS DE PRECISÃO: 1) Em siteMap.cores estão os elementos que REALMENTE usam cada cor agora (fundo, texto, borda) e o hex de cada um. Para trocar uma cor, mude SOMENTE os elementos listados na família pedida, ou a variável CSS de siteMap.vars cujo valor é essa cor. 2) É proibido usar seletor genérico (*, body, [class*=...], [style*=...]) para trocar cor. 3) Se a cor pedida não aparecer em siteMap.cores nem em siteMap.vars, diga isso em reply e deixe actions vazio, sem inventar. 4) Nunca altere elementos de outra família de cor. 5) Faça a menor mudança possível e descreva em reply exatamente quais seletores vão mudar.
6) Antes de responder: entenda o pedido, ache os alvos em siteMap e confirme que existem. Se o pedido for ambíguo, pergunte em reply e deixe actions vazio.
7) Nunca esconda, remova ou desative: menu inferior, botão do Studio, login, chat, botões de compra e de publicar. Nunca use display:none, visibility ou opacity:0 neles.
8) Prefira CSS a JS. Nunca gere JS que recarregue a página, redirecione, apague elementos ou mexa em localStorage.
9) Ao trocar uma cor, use exatamente a cor pedida e mantenha o texto legível (contraste).
10) Se o usuário errar algo (ex.: chamar de amarelo o que é laranja), diga isso com gentileza em reply e proponha o correto.
11) Para conversa ou dúvida, deixe actions vazio.
12) Em reply, diga em 1 ou 2 frases o que vai mudar e lembre que só vale depois de tocar em Aplicar.`;

  const configured = process.env.GEMINI_MODEL || process.env.GEMINI_MODERATION_MODEL;
  const models = [
    configured,
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-3.5-flash-lite"
  ].filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);

  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json"
          }
        }),
        signal: AbortSignal.timeout(15000)
      });

      if (!res.ok) {
        const errTxt = await res.text().catch(() => "");
        lastErr = new Error(`Gemini HTTP ${res.status} (${model}): ${errTxt.slice(0, 160)}`);
        continue;
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const match = rawText.match(/\{[\s\S]*\}/);
      if (!match) {
        lastErr = new Error(`Gemini (${model}) não retornou JSON válido`);
        continue;
      }
      const parsed = JSON.parse(match[0]);
      const applied = chatOnly
        ? { studioChanged: false, apkChanged: false, nextStudio: null, nextApk: null }
        : await applyComplexAiPlan(parsed, currentStudio, currentApk);

      return {
        reply: parsed.reply || "Comando executado!",
        actions: Array.isArray(parsed.actions) ? parsed.actions : [],
        applied
      };
    } catch (e) {
      lastErr = e;
    }
  }

  throw lastErr || new Error("Falha ao consultar Gemini");
}

router.post("/studio/ai", requireCreator, async (req, res) => {
  const prompt = String((req.body && req.body.prompt) || "").trim();
  const contextInfo = req.body && req.body.context ? req.body.context : {};
  const chatOnly = isChatModerationRequest(prompt, contextInfo);

  if (!prompt) {
    return res.status(400).json({ error: "Digite o que você quer que a IA faça." });
  }

  try {
    const parsed = await queryGeminiAi(prompt, contextInfo, chatOnly);
    return res.json({
      ok: true,
      engine: "gemini",
      mode: chatOnly ? "chat-moderator-only" : "studio-complex-commander",
      reply: parsed.reply,
      actions: parsed.actions,
      applied: parsed.applied
    });
  } catch (err) {
    console.warn("[Studio AI fallback local]:", err.message);
    if (chatOnly) {
      const snap = await getModerationSnapshot();
      return res.json({
        ok: true,
        engine: "chat-moderator-fallback",
        mode: "chat-moderator-only",
        reply: `Modo moderador do chat ativo (sem alterar a tela). Logs: ${snap.logs.length} | Usuários com aviso/mute/ban: ${snap.mutedUsers.length} | IPs bloqueados: ${snap.blockedIps.length}.`,
        actions: []
      });
    }
    return res.json({
      ok: false,
      engine: "gemini-error",
      error: err.message || "Falha ao processar comando complexo pela IA"
    });
  }
});

module.exports = router;
