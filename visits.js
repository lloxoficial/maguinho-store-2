const db = require("./db");

db.exec(`
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT,
  device TEXT,
  os TEXT,
  browser TEXT,
  path TEXT,
  at TEXT NOT NULL
);
`);

const insert = db.prepare(
  "INSERT INTO visits (ip, device, os, browser, path, at) VALUES (?, ?, ?, ?, ?, ?)"
);

function clean(v) {
  return String(v || "").replace(/"/g, "").trim();
}

function parse(uaRaw, modelRaw, platformRaw) {
  const ua = String(uaRaw || "");
  const model = clean(modelRaw);
  const platform = clean(platformRaw);
  let os = platform;
  let device = model;

  if (/Android/i.test(ua)) {
    const v = ua.match(/Android ([\d.]+)/);
    os = "Android" + (v ? " " + v[1] : "");
    if (!device) {
      const m = ua.match(/Android [\d.]+; ([^;)]+)/);
      if (m) device = m[1].replace(/ Build.*$/, "").trim();
    }
    if (device === "K") device = "Android (modelo oculto no 1º acesso)";
  } else if (/iPhone/.test(ua)) {
    os = "iOS";
    device = device || "iPhone";
  } else if (/iPad/.test(ua)) {
    os = "iPadOS";
    device = device || "iPad";
  } else if (/Windows/.test(ua)) {
    os = "Windows";
    device = device || "Computador";
  } else if (/Mac OS X/.test(ua)) {
    os = "macOS";
    device = device || "Mac";
  } else if (/curl|bot|python|wget/i.test(ua)) {
    os = os || "Script";
    device = "Script ou robô";
  } else if (/Linux/.test(ua)) {
    os = "Linux";
    device = device || "Computador";
  }

  let browser = "Desconhecido";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua)) browser = "Safari";
  else if (/curl|wget|python/i.test(ua)) browser = "Script";

  return {
    device: device || "Desconhecido",
    os: os || "Desconhecido",
    browser
  };
}

function logger(req, res, next) {
  res.setHeader("Accept-CH", "Sec-CH-UA-Model, Sec-CH-UA-Platform");

  if (req.method === "GET" && (req.path === "/" || req.path.endsWith(".html"))) {
    try {
      const d = parse(
        req.get("user-agent"),
        req.get("sec-ch-ua-model"),
        req.get("sec-ch-ua-platform")
      );
      insert.run(
        String(req.ip || ""),
        d.device,
        d.os,
        d.browser,
        req.path.slice(0, 100),
        new Date().toISOString()
      );
    } catch (e) {
      console.error("visits:", e.message);
    }
  }
  next();
}

setInterval(() => {
  const cut = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
  db.prepare("DELETE FROM visits WHERE at < ?").run(cut);
  db.prepare("DELETE FROM login_attempts WHERE at < ?").run(cut);
}, 6 * 3600 * 1000).unref();

module.exports = { logger };
