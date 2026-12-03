const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const db = require("./db");

const router = express.Router();
const nowIso = () => new Date().toISOString();

const avatarDir = path.join(__dirname, "public", "uploads", "avatars");
fs.mkdirSync(avatarDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, avatarDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
    const name = req.user.id + "_" + Date.now() + ext;
    cb(null, name);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /jpeg|jpg|png|webp/.test(file.mimetype);
    cb(ok ? null : new Error("Só são aceitas imagens JPG, PNG ou WEBP."), ok);
  }
});

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Faça login primeiro." });
  next();
}

router.put("/profile/bio", requireUser, async (req, res, next) => {
  try {
    let bio = String((req.body || {}).bio || "").trim();
    if (bio.length > 150) {
      return res.status(400).json({ error: "A bio pode ter no máximo 150 caracteres." });
    }
    await db.prepare("UPDATE users SET bio = ? WHERE id = ?").run(bio || null, req.user.id);
    res.json({ ok: true, bio });
  } catch (e) {
    next(e);
  }
});

router.post("/profile/avatar", requireUser, (req, res, next) => {
  upload.single("avatar")(req, res, async (err) => {
    try {
      if (err) {
        return res.status(400).json({ error: err.message || "Erro no upload." });
      }
      if (!req.file) {
        return res.status(400).json({ error: "Nenhuma imagem enviada." });
      }

      const relative = "/uploads/avatars/" + req.file.filename;

      const old = await db.prepare("SELECT avatar FROM users WHERE id = ?").get(req.user.id);
      if (old && old.avatar && old.avatar.startsWith("/uploads/avatars/")) {
        const oldPath = path.join(__dirname, "public", old.avatar);
        fs.unlink(oldPath, () => {});
      }

      await db.prepare("UPDATE users SET avatar = ? WHERE id = ?").run(relative, req.user.id);
      res.json({ ok: true, avatar: relative });
    } catch (e) {
      next(e);
    }
  });
});

router.get("/users/:id", requireUser, async (req, res, next) => {
  try {
    const targetId = String(req.params.id || "").trim();
    const isSelf = String(req.user.id) === targetId;

    const u = await db.prepare(`
      SELECT id, nickname, role, avatar, bio, created_at, vip_until
      FROM users WHERE id = ? AND banned = 0
    `).get(targetId);

    if (!u) return res.status(404).json({ error: "Usuário não encontrado." });

    if (!isSelf && u.role === "owner") {
      return res.status(403).json({ error: "Este perfil é privado." });
    }

    res.json({
      id: u.id,
      nickname: u.nickname,
      role: u.role,
      avatar: u.avatar,
      bio: u.bio,
      isOwner: u.role === "owner",
      vip: !!(u.vip_until && u.vip_until > nowIso()),
      since: u.created_at
    });
  } catch (e) {
    next(e);
  }
});

router.get("/profile/view", async (req, res, next) => {
  try {
    const targetId = String(req.query.id || "").trim();
    if (!targetId) return res.status(400).json({ error: "ID de usuário obrigatório." });
    const u = await db.prepare(`
      SELECT id, nickname, role, avatar, bio, created_at, vip_until, banned
      FROM users WHERE id = ?
    `).get(targetId);
    if (!u || u.banned) return res.status(404).json({ error: "Perfil não encontrado." });
    const products = await db.prepare(`
      SELECT id, name, price, buy_url, image, published_at
      FROM products WHERE seller_id = ? AND status = 'published'
      ORDER BY published_at DESC
    `).all(u.id);
    const viewerId = req.user ? req.user.id : null;
    res.json({
      isOwnProfile: Boolean(viewerId && viewerId === u.id),
      user: {
        id: u.id,
        nickname: u.nickname,
        role: u.role,
        avatar: u.avatar || null,
        bio: u.bio || "",
        createdAt: u.created_at,
        vipUntil: u.vip_until || null
      },
      products
    });
  } catch (e) {
    next(e);
  }
});

module.exports = router;
