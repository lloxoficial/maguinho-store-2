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

async function saveStudioState(nextState) {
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

router.get("/studio/state", async (req, res, next) => {
  try {
    const state = await getStudioState();
    const canEdit = isCreatorAccount(req.user);
    res.json({ state, canEdit });
  } catch (e) {
    next(e);
  }
});

router.post("/studio/save", requireCreator, async (req, res, next) => {
  try {
    const body = req.body || {};
    const saved = await saveStudioState(body.state || body);
    res.json({ ok: true, state: saved });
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
    url: `/uploads/studio/${req.file.filename}` }); });  router.get("/studio/assets", requireCreator, (req, res) => { const files = fs.readdirSync(studioUploadsDir) .filter((f) => /\.(png\vert{}jpe?g\vert{}webp\vert{}gif\vert{}svg)$/i.test(f)) .map((f) => ({ name: f, url: `/uploads/studio/${f}`,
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

async function queryGeminiAi(prompt, contextInfo, chatOnly) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY não definida");

  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const modSnap = chatOnly ? await getModerationSnapshot() : null;

  const systemInstruction = chatOnly
    ? `Você é a IA moderadora APENAS do chat do site "lojinha FF" do criador MAGUINHO CHEATS.
REGRAS ESTRITAS:
1. NUNCA altere o visual do site, NUNCA adicione banners, avisos, popups ou elementos na tela, e NUNCA retorne ações do tipo "patch", "add", "css" ou "js".
2. Responda SEMPRE com um único JSON válido neste formato:
{
  "reply": "
cat <<'EOF' > "$HOME/studio.js"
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

async function saveStudioState(nextState) {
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

router.get("/studio/state", async (req, res, next) => {
  try {
    const state = await getStudioState();
    const canEdit = isCreatorAccount(req.user);
    res.json({ state, canEdit });
  } catch (e) {
    next(e);
  }
});

router.post("/studio/save", requireCreator, async (req, res, next) => {
  try {
    const body = req.body || {};
    const saved = await saveStudioState(body.state || body);
    res.json({ ok: true, state: saved });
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
    url: `/uploads/studio/${req.file.filename}` }); });  router.get("/studio/assets", requireCreator, (req, res) => { const files = fs.readdirSync(studioUploadsDir) .filter((f) => /\.(png\vert{}jpe?g\vert{}webp\vert{}gif\vert{}svg)$/i.test(f)) .map((f) => ({ name: f, url: `/uploads/studio/${f}`,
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

async function queryGeminiAi(prompt, contextInfo, chatOnly) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY não definida");

  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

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
    : `Você é a IA embutida no site "lojinha FF" do criador MAGUINHO CHEATS.
Responda SEMPRE com um único JSON válido neste formato exato:
{
  "reply": "resposta amigável e direta em pt-BR",
  "actions": [
    { "type": "feature", "feature": "social_profile_and_instagram" },
    { "type": "patch", "selector": "seletor css", "text": "novo texto", "html": "html opcional", "iconUrl": "url opcional", "styles": { "color": "#ff6a00" }, "hidden": false },
    { "type": "add", "position": "prepend-body|append-body|before|after|inside", "anchorSelector": "", "html": "<div>...</div>" },
    { "type": "css", "css": "css global" },
    { "type": "js", "js": "js global" }
  ]
}
Regras:
- Se for conversa normal ("oi", dúvidas, ideias), deixe "actions": [] e responda em "reply".
- Se pedir para adicionar pessoas, ver perfil de pessoas, colocar foto do Instagram acima de produto ou no chat, inclua { "type": "feature", "feature": "social_profile_and_instagram" }.
Contexto atual: ${JSON.stringify(contextInfo).slice(0, 1500)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25,
        responseMimeType: "application/json"
      }
    }),
    signal: AbortSignal.timeout(12000)
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    throw new Error(`Gemini HTTP ${res.status}: ${errTxt.slice(0, 180)}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const match = rawText.match(/\{[\s\S]*\}/);
  if (!match) throw new Error("Gemini não retornou JSON válido");
  const parsed = JSON.parse(match[0]);
  return {
    reply: parsed.reply || "Pronto!",
    actions: Array.isArray(parsed.actions) ? parsed.actions : []
  };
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
      mode: chatOnly ? "chat-moderator-only" : "studio-assistant",
      reply: parsed.reply,
      actions: parsed.actions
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
      ok: true,
      engine: "smart-local",
      fallback: true
    });
  }
});

module.exports = router;
