
const express = require("express");
const session = require("express-session");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = 3000;

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!ADMIN_PASSWORD || !SESSION_SECRET) {
  console.error("Configure as variáveis de ambiente primeiro.");
  process.exit(1);
}

const DB_DIR = path.join(__dirname, "data");
const PRODUCTS_DB = path.join(DB_DIR, "products.json");
const USERS_DB = path.join(DB_DIR, "users.json");
const UPLOADS = path.join(__dirname, "public", "uploads");

fs.mkdirSync(DB_DIR, { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });

if (!fs.existsSync(PRODUCTS_DB)) fs.writeFileSync(PRODUCTS_DB, "[]");
if (!fs.existsSync(USERS_DB)) fs.writeFileSync(USERS_DB, "[]");

function readDB(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function saveDB(file, data) {
  const temp = file + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2));
  fs.renameSync(temp, file);
}

app.use(express.json({ limit: "1mb" }));

app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    maxAge: 8 * 60 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, "public")));

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => err ? reject(err) : resolve());
  });
}

function adminOnly(req, res, next) {
  if (!req.session.admin) {
    return res.status(401).json({ error: "Acesso administrativo negado." });
  }
  next();
}

function userOnly(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: "Faça login primeiro." });
  }
  next();
}

function validUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt
  };
}

// =================================
// CADASTRO DE USUÁRIOS
// =================================

app.post("/api/register", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (name.length < 2 || name.length > 60) {
      return res.status(400).json({ error: "Nome inválido." });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return res.status(400).json({ error: "E-mail inválido." });
    }

    if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
      return res.status(400).json({
        error: "A senha deve ter entre 8 e 72 bytes."
      });
    }

    const users = readDB(USERS_DB);

    if (users.some(u => u.email === email)) {
      return res.status(409).json({ error: "Este e-mail já está cadastrado." });
    }

    const user = {
      id: crypto.randomUUID(),
      name,
      email,
      passwordHash: await bcrypt.hash(password, 12),
      createdAt: new Date().toISOString()
    };

    users.push(user);
    saveDB(USERS_DB, users);

    await regenerateSession(req);
    req.session.userId = user.id;

    res.status(201).json({
      success: true,
      user: publicUser(user)
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Erro ao criar conta." });
  }
});

// =================================
// LOGIN DE USUÁRIOS
// =================================

app.post("/api/account/login", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    const users = readDB(USERS_DB);
    const user = users.find(u => u.email === email);

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: "E-mail ou senha incorretos." });
    }

    await regenerateSession(req);
    req.session.userId = user.id;

    res.json({ success: true, user: publicUser(user) });

  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Erro ao entrar." });
  }
});

// =================================
// PERFIL E SAÍDA
// =================================

app.get("/api/account/me", userOnly, (req, res) => {
  const users = readDB(USERS_DB);
  const user = users.find(u => u.id === req.session.userId);

  if (!user) {
    return res.status(401).json({ error: "Conta não encontrada." });
  }

  res.json({ user: publicUser(user) });
});

app.post("/api/account/logout", userOnly, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

// =================================
// ADMINISTRADOR
// =================================

app.post("/api/login", (req, res) => {
  if (req.body.password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Senha incorreta." });
  }

  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: "Erro no login." });

    req.session.admin = true;
    res.json({ success: true });
  });
});

app.post("/api/logout", adminOnly, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

app.get("/api/me", (req, res) => {
  res.json({ admin: !!req.session.admin });
});

// =================================
// PRODUTOS
// =================================

app.get("/api/products", (req, res) => {
  res.json(readDB(PRODUCTS_DB));
});

app.post("/api/products", adminOnly, (req, res) => {
  const { name, price, buyUrl } = req.body;

  if (!name || !price || !buyUrl || !validUrl(buyUrl)) {
    return res.status(400).json({ error: "Dados inválidos." });
  }

  const products = readDB(PRODUCTS_DB);

  const product = {
    id: crypto.randomUUID(),
    name: String(name).slice(0, 80),
    price: String(price).slice(0, 30),
    buyUrl,
    image: ""
  };

  products.push(product);
  saveDB(PRODUCTS_DB, products);
  res.json(product);
});

app.put("/api/products/:id", adminOnly, (req, res) => {
  const products = readDB(PRODUCTS_DB);
  const product = products.find(p => p.id === req.params.id);

  if (!product) return res.status(404).json({ error: "Produto não encontrado." });

  const { name, price, buyUrl } = req.body;

  if (!name || !price || !buyUrl || !validUrl(buyUrl)) {
    return res.status(400).json({ error: "Dados inválidos." });
  }

  product.name = String(name).slice(0, 80);
  product.price = String(price).slice(0, 30);
  product.buyUrl = buyUrl;

  saveDB(PRODUCTS_DB, products);
  res.json(product);
});

// =================================
// UPLOAD DE FOTOS
// =================================

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    cb(null, allowed.includes(file.mimetype));
  }
});

app.post(
  "/api/products/:id/image",
  adminOnly,
  upload.single("image"),
  (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Selecione uma imagem válida." });
    }

    const products = readDB(PRODUCTS_DB);
    const product = products.find(p => p.id === req.params.id);

    if (!product) return res.status(404).json({ error: "Produto não encontrado." });

    const extensions = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
      "image/gif": ".gif"
    };

    const filename = crypto.randomUUID() + extensions[req.file.mimetype];

    fs.writeFileSync(path.join(UPLOADS, filename), req.file.buffer);

    if (product.image && product.image.startsWith("/uploads/")) {
      const oldFile = path.join(UPLOADS, path.basename(product.image));
      if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
    }

    product.image = "/uploads/" + filename;
    saveDB(PRODUCTS_DB, products);

    res.json(product);
  }
);

app.delete("/api/products/:id", adminOnly, (req, res) => {
  const products = readDB(PRODUCTS_DB);
  const product = products.find(p => p.id === req.params.id);

  if (!product) return res.status(404).json({ error: "Produto não encontrado." });

  if (product.image && product.image.startsWith("/uploads/")) {
    const image = path.join(UPLOADS, path.basename(product.image));
    if (fs.existsSync(image)) fs.unlinkSync(image);
  }

  saveDB(PRODUCTS_DB, products.filter(p => p.id !== req.params.id));
  res.json({ success: true });
});

app.listen(PORT, "127.0.0.1", () => {
  console.log("MAGUINHO STORE ONLINE!");
  console.log("Loja: http://127.0.0.1:3000");
  console.log("Admin: http://127.0.0.1:3000/admin.html");
  console.log("Contas: http://127.0.0.1:3000/account.html");
});

