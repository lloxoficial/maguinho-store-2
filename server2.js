const fs = require("fs");
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const path = require("path");
const multer = require("multer");
const {
  detectTextViolation,
  evaluateTextViolation,
  detectImageViolation,
  applyViolationPunishment,
  ipBlockMiddleware,
  requireUnmutedChat
} = require("./moderation");

function saveChatAttachment(file) {
  if (!file) return null;
  const blockedExts = new Set([".exe", ".bat", ".cmd", ".sh", ".ps1", ".php", ".phtml", ".jsp", ".asp", ".aspx", ".py", ".rb", ".pl", ".jar", ".apk", ".msi", ".scr", ".vbs"]);
  const rawExt = path.extname(file.originalname || "").toLowerCase();
  if (blockedExts.has(rawExt)) {
    const err = new Error("Tipo de arquivo não permitido por segurança.");
    err.statusCode = 400;
    throw err;
  }
  const safeExt = rawExt && /^[a-z0-9.]+$/.test(rawExt) ? rawExt : (file.mimetype && file.mimetype.startsWith("image/") ? ".jpg" : ".bin");
  const safeBase = path.basename(file.originalname || "arquivo", rawExt).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "arquivo";
  const chatDir = path.join(__dirname, "public", "uploads", "chat");
  fs.mkdirSync(chatDir, { recursive: true });
  const fileName = Date.now() + "-" + crypto.randomBytes(4).toString("hex") + "-" + safeBase + safeExt;
  fs.writeFileSync(path.join(chatDir, fileName), file.buffer);
  return "/uploads/chat/" + fileName;
}

const chatUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const db = require("./db");
const { validateClientNick } = require("./nick");

const PORT = process.env.PORT || 3001;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET) {
  console.error("Configure a variavel SESSION_SECRET primeiro.");
  process.exit(1);
}

const DAY = 24 * 60 * 60 * 1000;
const SESSION_MS = 30 * DAY;
const DUMMY_HASH = bcrypt.hashSync("senha-falsa-para-timing", 12);

class SqliteStore extends session.Store {
  get(sid, cb) {
    (async () => {
      try {
        const r = await db.prepare("SELECT data, expires_at FROM sessions WHERE sid = ?").get(sid);
        if (!r) return cb(null, null);
        if (Number(r.expires_at) < Date.now()) return this.destroy(sid, () => cb(null, null));
        cb(null, JSON.parse(r.data));
      } catch (e) {
        cb(e);
      }
    })();
  }
  set(sid, sess, cb) {
    (async () => {
      try {
        const exp = sess.cookie && sess.cookie.expires
          ? new Date(sess.cookie.expires).getTime()
          : Date.now() + SESSION_MS;
        await db.prepare(
          "INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at"
        ).run(sid, JSON.stringify(sess), exp);
        if (cb) cb(null);
      } catch (e) {
        if (cb) cb(e);
      }
    })();
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
  destroy(sid, cb) {
    (async () => {
      try {
        await db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
        if (cb) cb(null);
      } catch (e) {
        if (cb) cb(e);
      }
    })();
  }
}

setInterval(() => {
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now()).catch(() => {});
}, 60 * 60 * 1000).unref();

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(require("./visits").logger);

function getClientIp(req) {
  const cfIp = String(req.headers["cf-connecting-ip"] || "").trim();
  if (cfIp) return cfIp;
  return String(req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

app.use((req, res, next) => {
  req.clientIp = getClientIp(req);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

const authAttempts = new Map();
function limitAuthRoutes(req, res, next) {
  if (req.path !== "/api/auth/login" && req.path !== "/api/auth/register") return next();
  const ip = req.clientIp || "unknown";
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxHits = 12;
  const list = (authAttempts.get(ip) || []).filter(ts => now - ts < windowMs);
  if (list.length >= maxHits) {
    return res.status(429).json({ error: "Muitas tentativas. Aguarde 1 minuto." });
  }
  list.push(now);
  authAttempts.set(ip, list);
  next();
}
app.use(limitAuthRoutes);

const rateBucket = new Map();
const aiScanCooldown = new Map();
const obviousAttackRe = /(\.\.\/|\.\.\\|%2e%2e|\/etc\/passwd|\/\.env|\/\.git|wp-admin|phpmyadmin|<script|javascript:|union\s+select|drop\s+table)/i;

function securityGuardMiddleware(req, res, next) {
  if (req.user && req.user.role === "owner") return next();
  const ip = req.clientIp || getClientIp(req) || "unknown";
  const now = Date.now();

  const windowMs = 10 * 1000;
  const maxReq = 90;
  const hits = (rateBucket.get(ip) || []).filter(t => now - t < windowMs);
  if (hits.length >= maxReq) {
    return res.status(429).json({ error: "Muitas requisições em pouco tempo. Aguarde alguns segundos." });
  }
  hits.push(now);
  rateBucket.set(ip, hits);

  const targetUrl = String(req.originalUrl || req.url || "");
  const bodySample = req.body && typeof req.body === "object"
    ? JSON.stringify(req.body).slice(0, 600)
    : "";

  const isChatPost = req.method === "POST" && /^\/api\/chat\b/i.test(targetUrl);
  const isAccountOrMutationAttempt =
    /^\/api\/auth\b/i.test(targetUrl) ||
    /^\/api\/(profile|owner|admin|studio)\b/i.test(targetUrl) ||
    (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !isChatPost);

  if (!isChatPost && (obviousAttackRe.test(targetUrl) || obviousAttackRe.test(bodySample))) {
    if (isAccountOrMutationAttempt) {
      const logDir = path.join(__dirname, "storage", "mod_logs");
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(
        path.join(logDir, "events.log"),
        JSON.stringify({
          at: new Date().toISOString(),
          kind: "account_or_mutation_intrusion_attempt",
          ip,
          method: req.method,
          path: targetUrl.slice(0, 200)
        }) + "\n",
        "utf8"
      );
      return res.status(403).json({
        error: `IP ${ip} (seu IP está exposto) — esta tentativa de invasão será informada ao Maguinho.`
      });
    }
    return res.status(403).json({ error: "Requisição bloqueada por política de segurança." });
  }

  res.on("finish", () => {
    if (res.statusCode === 401 || res.statusCode === 403) {
      const lastScan = aiScanCooldown.get(ip) || 0;
      if (now - lastScan > 30 * 1000) {
        aiScanCooldown.set(ip, now);
        const { detectSecurityThreatWithAi } = require("./moderation");
        detectSecurityThreatWithAi({
          ip,
          method: req.method,
          path: targetUrl.slice(0, 200),
          status: res.statusCode,
          ua: String(req.headers["user-agent"] || "").slice(0, 140)
        }).then(verdict => {
          if (verdict && verdict.malicious) {
            const logDir = path.join(__dirname, "storage", "mod_logs");
            fs.mkdirSync(logDir, { recursive: true });
            fs.appendFileSync(
              path.join(logDir, "events.log"),
              JSON.stringify({
                at: new Date().toISOString(),
                kind: "ai_security_alert",
                ip,
                path: targetUrl.slice(0, 200),
                severity: verdict.severity,
                reason: verdict.reason
              }) + "\n",
              "utf8"
            );
          }
        }).catch(() => {});
      }
    }
  });

  next();
}
app.use(securityGuardMiddleware);

app.use(express.static(path.join(__dirname, "public")));
app.use(express.json({ limit: "100kb" }));
app.use(session({
  name: "maguinho.sid",
  store: new SqliteStore(),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_MS
  }
}));

const nowIso = () => new Date().toISOString();

function regenerate(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => (err ? reject(err) : resolve()));
  });
}

function destroySession(req) {
  return new Promise(resolve => req.session.destroy(() => resolve()));
}

function publicUser(u) {
  return {
    id: u.id,
    nickname: u.nickname,
    role: u.role,
    avatar: u.avatar || null,
    bio: u.bio || "",
    isOwner: u.role === "owner",
    since: u.role === "owner" && u.display_since ? u.display_since : u.created_at,
    vip: !!u.vip_until && u.vip_until > nowIso(),
    needsSetup: !u.nickname || !u.role
  };
}

app.use(async (req, res, next) => {
  try {
    req.user = null;
    const id = req.session && req.session.userId;
    if (id) {
      const u = await db.prepare("SELECT * FROM users WHERE id = ?").get(id);
      if (u && !u.banned) req.user = u;
      else await destroySession(req);
    }
    next();
  } catch (e) {
    next(e);
  }
});

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Faça login primeiro." });
  next();
}

function checkPassword(pw) {
  return pw.length >= 8 && Buffer.byteLength(pw, "utf8") <= 72;
}

app.get("/api/auth/nick-check", async (req, res, next) => {
  try {
    const check = validateClientNick(req.query.nick);
    if (!check.ok) {
      return res.json({ ok: false, blocked: !!check.blocked, error: check.error });
    }
    const dup = await db.prepare("SELECT 1 AS x FROM users WHERE nickname = ?").get(check.nick);
    if (dup) return res.json({ ok: false, error: "Esse nickname já está em uso." });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const body = req.body || {};
    const check = validateClientNick(body.nickname);

    if (!check.ok) {
      return res.status(400).json({ error: check.error, blocked: !!check.blocked });
    }
    if (!["buyer", "seller"].includes(body.role)) {
      return res.status(400).json({ error: "Escolha conta de comprador ou vendedor." });
    }
    const pw = String(body.password || "");
    if (!checkPassword(pw)) {
      return res.status(400).json({ error: "A senha deve ter de 8 a 72 caracteres." });
    }
    if (await db.prepare("SELECT 1 AS x FROM users WHERE nickname = ?").get(check.nick)) {
      return res.status(409).json({ error: "Esse nickname já está em uso." });
    }

    const id = crypto.randomUUID();
    const hash = await bcrypt.hash(pw, 12);

    try {
      await db.prepare(
        "INSERT INTO users (id, nickname, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(id, check.nick, check.nick, hash, body.role, nowIso());
    } catch (e) {
      if (String(e.message).includes("UNIQUE")) {
        return res.status(409).json({ error: "Esse nickname já está em uso." });
      }
      throw e;
    }

    await regenerate(req);
    req.session.userId = id;
    const u = await db.prepare("SELECT * FROM users WHERE id = ?").get(id);
    res.status(201).json({ user: publicUser(u) });
  } catch (e) {
    next(e);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const body = req.body || {};
    const login = String(body.login || "").trim().slice(0, 254);
    const pw = String(body.password || "");
    if (!login || !pw || pw.length > 128) {
      return res.status(400).json({ error: "Informe nickname e senha." });
    }

    const u = await db.prepare("SELECT * FROM users WHERE nickname = ?").get(login);
    const ok = await bcrypt.compare(pw, u ? u.password_hash : DUMMY_HASH);
    const success = (u && ok) ? 1 : 0;

    await db.prepare("INSERT INTO login_attempts (nickname, ip, success, at) VALUES (?, ?, ?, ?)")
      .run(login.slice(0, 60), String(req.ip || ""), success, nowIso());

    if (!success) return res.status(401).json({ error: "Nickname ou senha incorretos." });
    if (u.banned) return res.status(403).json({ error: "Esta conta foi banida." });

    await db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(nowIso(), u.id);

    await regenerate(req);
    req.session.userId = u.id;
    const fresh = await db.prepare("SELECT * FROM users WHERE id = ?").get(u.id);
    res.json({ user: publicUser(fresh) });
  } catch (e) {
    next(e);
  }
});

app.get("/api/auth/me", (req, res) => {
  if (!req.user) return res.status(401).json({ error: "Não autenticado." });
  res.json({ user: publicUser(req.user) });
});

app.post("/api/auth/logout", async (req, res, next) => {
  try {
    await destroySession(req);
    res.clearCookie("maguinho.sid");
    res.json({ success: true });
  } catch (e) {
    next(e);
  }
});

app.post("/api/auth/complete-profile", requireUser, async (req, res, next) => {
  try {
    const u = req.user;
    const body = req.body || {};

    if (u.nickname && u.role) {
      return res.status(400).json({ error: "Seu perfil já está completo." });
    }

    let nick = u.nickname;
    if (!nick) {
      const check = validateClientNick(body.nickname);
      if (!check.ok) {
        return res.status(400).json({ error: check.error, blocked: !!check.blocked });
      }
      if (await db.prepare("SELECT 1 AS x FROM users WHERE nickname = ?").get(check.nick)) {
        return res.status(409).json({ error: "Esse nickname já está em uso." });
      }
      nick = check.nick;
    }

    let role = u.role;
    if (!role) {
      if (!["buyer", "seller"].includes(body.role)) {
        return res.status(400).json({ error: "Escolha conta de comprador ou vendedor." });
      }
      role = body.role;
    }

    await db.prepare("UPDATE users SET nickname = ?, role = ? WHERE id = ?").run(nick, role, u.id);
    const fresh = await db.prepare("SELECT * FROM users WHERE id = ?").get(u.id);
    res.json({ user: publicUser(fresh) });
  } catch (e) {
    next(e);
  }
});

app.get("/api/products", async (req, res, next) => {
  try {
    const rows = await db.prepare(`
      SELECT p.id, p.name, p.price, p.buy_url, p.image, p.published_at,
             u.id AS seller_id, u.nickname AS seller_nick, u.role AS seller_role, u.avatar AS seller_avatar
      FROM products p
      LEFT JOIN users u ON u.id = p.seller_id
      WHERE p.status = 'published' AND (u.id IS NULL OR u.banned = 0)
      ORDER BY p.published_at DESC
    `).all();

    res.json(rows.map(r => ({
      id: r.id,
      name: r.name,
      price: r.price,
      buyUrl: r.buy_url,
      image: r.image,
      publishedAt: r.published_at,
      seller: r.seller_id
        ? { id: r.seller_id, nickname: r.seller_nick, avatar: r.seller_avatar || null, isOwner: r.seller_role === "owner" }
        : null
    })));
  } catch (e) {
    next(e);
  }
});

app.use("/api", require("./extras"));
app.use("/api", require("./profile"));
app.use("/api", require("./studio"));

app.get("/api/chat", requireUser, async (req, res, next) => {
  try {
    const rows = await db.prepare(
      "SELECT id, user_id, nickname, role, message, image_url, created_at FROM chat_messages ORDER BY id DESC LIMIT 50"
    ).all();
    res.json({ messages: rows.reverse() });
  } catch (e) {
    next(e);
  }
});

app.post("/api/chat", requireUser, requireUnmutedChat, chatUpload.single("image"), async (req, res, next) => {
  try {
    const body = req.body || {};
    const rawText = body.message != null ? body.message : (body.text != null ? body.text : "");
    const text = String(rawText).trim().slice(0, 500);
    const file = req.file || null; console.log("[CHAT_UPLOAD_DEBUG]", req.path, "textLen=", text.length, "file=", file ? { name: file.originalname, mime: file.mimetype, size: file.size } : null);

    if (!text && !file) {
      return res.status(400).json({ error: "Digite uma mensagem ou envie uma imagem." });
    }

    const textHit = text ? await evaluateTextViolation(text) : null;
    if (textHit) {
      const pun = await applyViolationPunishment({
        req,
        user: req.user,
        category: textHit.category,
        detail: text
      });
      if (pun.blocked || !pun.immune) {
        return res.status(403).json({
          error: "Mensagem bloqueada pela moderação.",
          punishment: pun
        });
      }
    }

    if (file) {
      const imgHit = await detectImageViolation(file.buffer, file.mimetype);
      if (imgHit) {
        const ext = path.extname(file.originalname || ".jpg") || ".jpg";
        const pun = await applyViolationPunishment({
          req,
          user: req.user,
          category: imgHit.category,
          detail: "Imagem proibida enviada no chat",
          fileBuffer: file.buffer,
          ext
        });
        if (pun.blocked || !pun.immune) {
          return res.status(403).json({
            error: "Imagem proibida detectada e salva nos logs.",
            punishment: pun
          });
        }
      }
    }

    let savedUrl = null;
    if (file) {
      const blockedExts = new Set([".exe", ".bat", ".cmd", ".sh", ".ps1", ".php", ".phtml", ".jsp", ".asp", ".aspx", ".py", ".rb", ".pl", ".jar", ".apk", ".msi", ".scr", ".vbs"]);
      const rawExt = path.extname(file.originalname || "").toLowerCase();
      if (blockedExts.has(rawExt)) {
        return res.status(400).json({ error: "Tipo de arquivo não permitido por segurança." });
      }
      const safeExt = rawExt && /^[a-z0-9.]+$/.test(rawExt) ? rawExt : (file.mimetype && file.mimetype.startsWith("image/") ? ".jpg" : ".bin");
      const safeBase = path.basename(file.originalname || "arquivo", rawExt).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "arquivo";
      const chatDir = path.join(__dirname, "public", "uploads", "chat");
      fs.mkdirSync(chatDir, { recursive: true });
      const fileName = Date.now() + "-" + crypto.randomBytes(4).toString("hex") + "-" + safeBase + safeExt;
      fs.writeFileSync(path.join(chatDir, fileName), file.buffer);
      savedUrl = "/uploads/chat/" + fileName;
    }

    const createdAt = nowIso();
    const info = await db.prepare(
      "INSERT INTO chat_messages (user_id, nickname, role, message, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(req.user.id, req.user.nickname, req.user.role, text || null, savedUrl, createdAt);

    const msg = {
      id: info.lastInsertRowid,
      user_id: req.user.id,
      nickname: req.user.nickname,
      role: req.user.role,
      message: text || null,
      image_url: savedUrl,
      created_at: createdAt
    };

    res.status(201).json({ ok: true, message: msg, data: msg });
  } catch (e) {
    next(e);
  }
});

app.delete("/api/chat/:id", requireUser, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "ID inválido." });
    const row = await db.prepare("SELECT id, user_id FROM chat_messages WHERE id = ?").get(id);
    if (!row) return res.status(404).json({ error: "Mensagem não encontrada." });
    const isOwner = String(req.user.role || "").toLowerCase() === "owner";
    if (!isOwner && String(row.user_id) !== String(req.user.id)) {
      return res.status(403).json({ error: "Sem permissão para apagar esta mensagem." });
    }
    await db.prepare("DELETE FROM chat_messages WHERE id = ?").run(id);
    res.json({ ok: true });
  } catch (e) {
    next(e);
}
});

app.get("/api/chat/messages", requireUser, async (req, res, next) => {
  try {
    const rows = await db.prepare(
      "SELECT id, user_id, nickname, role, message, image_url, created_at FROM chat_messages ORDER BY id DESC LIMIT 50"
    ).all();
    res.json({ messages: rows.reverse() });
  } catch (e) {
    next(e);
  }
});

app.post("/api/chat/send", requireUser, requireUnmutedChat, chatUpload.single("image"), async (req, res, next) => {
  try {
    const body = req.body || {};
    const text = String(body.message || "").trim().slice(0, 500);
    const file = req.file || null;

    if (!text && !file) {
      return res.status(400).json({ error: "Envie uma mensagem ou uma imagem." });
    }

    const textHit = text ? await evaluateTextViolation(text, req.user) : null;
    if (textHit) {
      const pun = await applyViolationPunishment({
        req,
        user: req.user,
        category: textHit.category,
        detail: text
      });
      if (pun.blocked) {
        return res.status(403).json({ error: "Conteúdo proibido detectado.", punishment: pun });
      }
    }

    if (file) {
      const imgHit = await detectImageViolation(file.buffer, file.mimetype);
      if (imgHit) {
        const ext = path.extname(file.originalname || ".jpg") || ".jpg";
        const pun = await applyViolationPunishment({
          req,
          user: req.user,
          category: imgHit.category,
          detail: "Imagem sinalizada na moderação",
          fileBuffer: file.buffer,
          ext
        });
        if (pun.blocked || !pun.immune) {
          return res.status(403).json({
            error: "Imagem proibida detectada e salva nos logs.",
            punishment: pun
          });
        }
      }
    }

    let savedUrl = null;
    try {
      savedUrl = saveChatAttachment(file);
    } catch (e) {
      return res.status(e.statusCode || 400).json({ error: e.message });
    }

    const createdAt = nowIso();
    const info = await db.prepare(
      "INSERT INTO chat_messages (user_id, nickname, role, message, image_url, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(req.user.id, req.user.nickname, req.user.role, text || null, savedUrl, createdAt);

    res.status(201).json({
      ok: true,
      message: {
        id: info.lastInsertRowid,
        user_id: req.user.id,
        nickname: req.user.nickname,
        role: req.user.role,
        message: text || null,
        image_url: savedUrl,
        created_at: createdAt
      }
    });
  } catch (e) {
    next(e);
  }
});

app.use((err, req, res, next) => {
  if (err && err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Arquivo excede o tamanho máximo permitido." });
  }
  if (err && err.statusCode) {
    return res.status(err.statusCode).json({ error: err.message || "Requisição inválida." });
  }
  console.error("Erro não tratado:", err);
  res.status(500).json({ error: "Erro interno do servidor." });
});

async function start() {
  if (typeof db.init === "function") {
    await db.init();
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      nickname TEXT NOT NULL,
      role TEXT NOT NULL,
      message TEXT,
      image_url TEXT,
      created_at TEXT NOT NULL
    )
  `);

  app.listen(PORT, "0.0.0.0", () => {
    console.log("MAGUINHO STORE 2.0 (teste) em http://127.0.0.1:" + PORT);
  });
}

start().catch((err) => {
  console.error("Falha ao iniciar servidor:", err);
  process.exit(1);
});
