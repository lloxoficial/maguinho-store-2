const fs = require("fs");
const express = require("express");
const db = require("./db");

const router = express.Router();
const nowIso = () => new Date().toISOString();

db.exec(`
CREATE TABLE IF NOT EXISTS product_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  ip TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clicks_product ON product_clicks(product_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
`);

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Faça login primeiro." });
  next();
}

function requireOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Faça login primeiro." });
  if (req.user.role !== "owner") return res.status(403).json({ error: "Acesso negado." });
  next();
}

function audit(req, action, target, details) {
  db.prepare(
    "INSERT INTO audit_log (actor_id, action, target, details, ip, at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(req.user.id, action, target || null, details || null, String((req && req.clientIp) || req.ip || ""), nowIso());
}

router.post("/products/:id/click", (req, res) => {
  const p = db
    .prepare("SELECT id, seller_id FROM products WHERE id = ? AND status = 'published'")
    .get(req.params.id);
  if (!p) return res.status(404).json({ error: "Produto não encontrado." });

  if (req.user && req.user.id === p.seller_id) return res.json({ ok: true });

  const ip = String((req && req.clientIp) || req.ip || "");
  const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const dup = db
    .prepare("SELECT 1 AS x FROM product_clicks WHERE product_id = ? AND ip = ? AND at > ?")
    .get(p.id, ip, since);

  if (!dup) {
    db.prepare("INSERT INTO product_clicks (product_id, ip, at) VALUES (?, ?, ?)")
      .run(p.id, ip, nowIso());
  }
  res.json({ ok: true });
});

router.get("/stats/products", requireUser, (req, res) => {
  const owner = req.user.role === "owner";
  const week = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();

  const sql = `
    SELECT p.id, p.name, u.nickname AS seller,
      (SELECT COUNT(*) FROM product_clicks c WHERE c.product_id = p.id) AS total,
      (SELECT COUNT(*) FROM product_clicks c WHERE c.product_id = p.id AND c.at > ?) AS week
    FROM products p
    LEFT JOIN users u ON u.id = p.seller_id
    ${owner ? "" : "WHERE p.seller_id = ?"}
    ORDER BY total DESC, p.name ASC
  `;
  const rows = db.prepare(sql).all(...(owner ? [week] : [week, req.user.id]));

  res.json({
    owner,
    products: rows.map(r => ({
      id: r.id,
      name: r.name,
      seller: r.seller,
      total: Number(r.total),
      week: Number(r.week)
    }))
  });
});

router.get("/owner/logs", requireOwner, (req, res) => {
  const visits = db
    .prepare("SELECT ip, device, os, browser, path, at FROM visits ORDER BY id DESC LIMIT 200")
    .all();
  const logins = db
    .prepare("SELECT nickname, ip, success, at FROM login_attempts ORDER BY id DESC LIMIT 100")
    .all();
  audit(req, "view_logs", null, null);
  res.json({ visits, logins });
});

try { db.exec("ALTER TABLE chat_messages ADD COLUMN image_url TEXT"); } catch (_) {}

db.exec(`
CREATE TABLE IF NOT EXISTS chat_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  message_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'mention',
  seen INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_notif_user_seen ON chat_notifications(user_id, seen);
CREATE TABLE IF NOT EXISTS chat_read_state (
  user_id TEXT PRIMARY KEY,
  last_read_at TEXT NOT NULL
);
`);

const postTimes = new Map();



router.get("/chat/notifications", requireUser, (req, res) => {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM chat_notifications WHERE user_id = ? AND seen = 0").get(req.user.id);
  res.json({ unread: Number(row?.cnt || 0) });
});

router.post("/chat/notifications/read", requireUser, (req, res) => {
  db.prepare("UPDATE chat_notifications SET seen = 1 WHERE user_id = ? AND seen = 0").run(req.user.id);
  db.prepare("INSERT INTO chat_read_state (user_id, last_read_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at")
    .run(req.user.id, nowIso());
  res.json({ ok: true, unread: 0 });
});

router.get("/chat", requireUser, (req, res) => {
  try {
    db.prepare("UPDATE chat_notifications SET seen = 1 WHERE user_id = ? AND seen = 0").run(req.user.id);
    db.prepare("INSERT INTO chat_read_state (user_id, last_read_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET last_read_at = excluded.last_read_at")
      .run(req.user.id, nowIso());
  } catch (_) {}
  const now = nowIso();
  const rows = db.prepare(`
    SELECT m.id, m.text, m.image_url, m.at, u.id AS user_id, u.nickname, u.role, u.vip_until
    FROM chat_messages m
    JOIN users u ON u.id = m.user_id
    WHERE m.deleted = 0 AND u.banned = 0
    ORDER BY m.id DESC
    LIMIT 50
  `).all().reverse();

  res.json({
    me: { id: req.user.id, isOwner: req.user.role === "owner" },
    messages: rows.map(r => ({
      id: r.id,
      userId: r.user_id,
      nickname: r.nickname,
      isOwner: r.role === "owner",
      vip: !!r.vip_until && r.vip_until > now,
      text: r.text,
      image_url: r.image_url || null,
      at: r.at
    }))
  });
});

const multer = require("multer");
const path = require("path");
const crypto = require("crypto");
const chatUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// CHAT_ATTACHMENT_ENABLED
router.post("/chat", requireUser, chatUpload.single("image"), async (req, res) => {
  if (!req.user.nickname) {
    return res.status(403).json({ error: "Complete seu perfil antes de usar o chat." });
  }
  const body = req.body || {};
  const raw = body.text != null ? body.text : (body.message != null ? body.message : "");
  const text = String(raw).replace(/\s+/g, " ").trim();
  const file = req.file || null;
  if (!text && !file) return res.status(400).json({ error: "Digite uma mensagem ou envie uma foto/arquivo." });
  if (text.length > 200) return res.status(400).json({ error: "Máximo de 200 caracteres." });

  const { evaluateTextViolation, applyViolationPunishment, replyChatCommandAi } = require("./moderation");
  const fastRuleHit = require("./moderation").detectTextViolation(text);
  if (fastRuleHit && !require("./moderation").isOwnerUser(req.user)) {
    const pun = applyViolationPunishment({
      req,
      user: req.user,
      category: fastRuleHit.category,
      detail: text
    });
    if (pun.blocked || !pun.immune) {
      return res.status(403).json({
        error: "Mensagem bloqueada pela moderação.",
        punishment: pun
      });
    }
  }

  let savedUrl = null;
  if (file) {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const safeExt = /^[a-z0-9.]+$/.test(ext) ? ext : ".jpg";
    const fileName = Date.now() + "_" + crypto.randomBytes(4).toString("hex") + safeExt;
    const uploadDir = path.join(__dirname, "public", "uploads", "chat");
    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, fileName), file.buffer);
    savedUrl = "/uploads/chat/" + fileName;
  }

  const info = db.prepare("INSERT INTO chat_messages (user_id, text, image_url, at) VALUES (?, ?, ?, ?)")
    .run(req.user.id, text || "", savedUrl, nowIso());
  const insertedId = info.lastInsertRowid;

  try {
    const mentionedNicks = Array.from(new Set((text.match(/@([a-zA-Z0-9_.-]{2,32})/g) || []).map(s => s.slice(1).toLowerCase())));
    if (mentionedNicks.length) {
      for (const nick of mentionedNicks) {
        const targetUser = db.prepare("SELECT id FROM users WHERE LOWER(nickname) = ?").get(nick);
        if (targetUser && String(targetUser.id) !== String(req.user.id)) {
          db.prepare("INSERT INTO chat_notifications (user_id, message_id, kind, seen, created_at) VALUES (?, ?, 'mention', 0, ?)")
            .run(targetUser.id, insertedId, nowIso());
        }
      }
    }
  } catch (_) {}

  res.status(201).json({ ok: true, id: insertedId, image_url: savedUrl });

  setImmediate(async () => {
    try {
      const hit = await evaluateTextViolation(text, req.user);
      if (hit) {
        db.prepare("UPDATE chat_messages SET deleted = 1 WHERE id = ?").run(insertedId);
        applyViolationPunishment({
          req,
          user: req.user,
          category: hit.category,
          detail: text
        });
        return;
      }
      if (/^\/ia(\s|$)/i.test(text)) {
        const question = text.replace(/^\/ia\b/i, "").trim();
        const aiReply = await replyChatCommandAi(question, req.user);
        const aiUser = db.prepare("SELECT id FROM users WHERE role = 'owner' LIMIT 1").get() || req.user;
        db.prepare("INSERT INTO chat_messages (user_id, text, image_url, at) VALUES (?, ?, ?, ?)")
          .run(aiUser.id, "🤖 IA: " + aiReply, null, nowIso());
      }
    } catch (err) {
      console.error("[Chat Async AI]", err);
    }
  });
});
router.delete("/chat/:id", requireOwner, (req, res) => {
  const r = db.prepare("UPDATE chat_messages SET deleted = 1 WHERE id = ?").run(req.params.id);
  if (!Number(r.changes)) return res.status(404).json({ error: "Mensagem não encontrada." });
  audit(req, "chat_delete", String(req.params.id), null);
  res.json({ success: true });
});

router.post("/owner/ban", requireOwner, (req, res) => {
  const body = req.body || {};
  const id = String(body.userId || "");
  const target = db.prepare("SELECT id, nickname, role FROM users WHERE id = ?").get(id);

  if (!target) return res.status(404).json({ error: "Usuário não encontrado." });
  if (target.role === "owner") return res.status(400).json({ error: "O dono não pode ser banido." });
  if (String(target.id) === String(req.user.id)) return res.status(400).json({ error: "Você não pode banir a própria conta." });

  db.prepare("UPDATE users SET banned = 1, banned_at = ?, banned_reason = ? WHERE id = ?")
    .run(nowIso(), String(body.reason || "").slice(0, 200), id);
  db.prepare("DELETE FROM sessions WHERE data LIKE ?").run('%"userId":"' + id + '"%');
  db.prepare("UPDATE chat_messages SET deleted = 1 WHERE user_id = ?").run(id);

  audit(req, "ban_user", id, target.nickname);
  res.json({ success: true });
});

module.exports = router;
