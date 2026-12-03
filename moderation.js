const fs = require("fs");
const path = require("path");
const db = require("./db");

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const THREE_MONTHS_MS = 90 * 24 * 60 * 60 * 1000;

const modLogDir = path.join(__dirname, "storage", "mod_logs");
const modImagesDir = path.join(modLogDir, "images");
const modEventsFile = path.join(modLogDir, "events.log");

fs.mkdirSync(modImagesDir, { recursive: true });

function ensureModerationSchema() {
  const cols = db.prepare("PRAGMA table_info(users)").all().map((c) => c.name);
  if (!cols.includes("chat_warnings")) {
    db.exec("ALTER TABLE users ADD COLUMN chat_warnings INTEGER NOT NULL DEFAULT 0");
  }
  if (!cols.includes("chat_muted_until")) {
    db.exec("ALTER TABLE users ADD COLUMN chat_muted_until TEXT");
  }
  if (!cols.includes("chat_mute_cycle_done")) {
    db.exec("ALTER TABLE users ADD COLUMN chat_mute_cycle_done INTEGER NOT NULL DEFAULT 0");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS blocked_ips (
      ip TEXT PRIMARY KEY,
      reason TEXT,
      blocked_until TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS moderation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      nickname TEXT,
      ip TEXT,
      kind TEXT NOT NULL,
      category TEXT NOT NULL,
      detail TEXT,
      image_path TEXT,
      created_at TEXT NOT NULL
    )
  `);
}

ensureModerationSchema();

function nowIso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function getClientIp(req) {
  const cfIp = req && req.headers && String(req.headers["cf-connecting-ip"] || "").trim();
  if (cfIp) return cfIp.replace(/^::ffff:/, "");
  if (req && req.clientIp) return String(req.clientIp).replace(/^::ffff:/, "");
  const raw = (req && (req.ip || (req.headers && req.headers["x-forwarded-for"]))) || "";
  const first = String(raw).split(",")[0].trim();
  return first.replace(/^::ffff:/, "") || "unknown";
}

function isOwnerUser(user) {
  if (!user) return false;
  return String(user.role || "").toLowerCase() === "owner" || !!user.isOwner;
}

function normalizeText(input) {
  return String(input || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/([a-z0-9])\1{2,}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// Palavras e expressões proibidas comuns (racismo, exploração infantil, discurso de ódio e xingamentos pesados)
const BANNED_WORD_RULES = [
  {
    category: "pedofilia",
    words: [
      "pedofilo", "pedofilia", "pedofilias", "childporn", "cp",
      "abuso infantil", "sexo infantil", "menor de idade"
    ]
  },
  {
    category: "racismo",
    words: [
      "macaco", "macacos", "macaca", "macacas",
      "crioulo", "crioula", "tiiao", "tiao",
      "primata", "primatas", "senzala", "subraca", "racista", "racismo"
    ]
  },
  {
    category: "discurso_de_odio",
    words: [
      "nazista", "nazismo", "sieg heil", "holocausto",
      "viado", "viados", "bicha", "bichas", "sapatão", "sapatao",
      "traveco", "xenofobo", "xenofobia"
      ]
  },
  {
    category: "xingamento_pesado",
    words: [
      "lixo", "verme", "imundo", "nojento", "escória", "escoria",
      "desgraca", "desgracado", "desgracada", "idiota", "imbecil",
      "otario", "otaria", "babaca", "arrombado", "arrombada",
      "fdp", "filho da puta", "filha da puta", "puta", "vagabundo", "vagabunda",
      "corno", "corna", "burro", "burra", "inutil", "merda", "bosta"
    ]
  }
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function detectTextViolation(text) {
  const clean = normalizeText(text);
  if (!clean) return null;

  for (const group of BANNED_WORD_RULES) {
    for (const word of group.words) {
      const normWord = normalizeText(word);
      if (!normWord) continue;
      const re = new RegExp(`(^|\\s)${escapeRegex(normWord)}(\\s|$)`, "i");
      if (re.test(clean)) {
        return { category: group.category, matchedWord: normWord };
      }
    }
  }
  return null;
}

async function detectImageViolation(fileBuffer, mimetype = "", externalClassifier = null) {
  if (!fileBuffer || !Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    return null;
  }
  if (typeof externalClassifier === "function") {
    const res = await externalClassifier(fileBuffer, mimetype);
    if (res && res.flagged) {
      return { category: res.category || "nude" };
    }
  }
  return null;
}

function saveViolationImage(fileBuffer, originalExt = ".jpg", userId = "anon") {
  const safeExt = /^\.[a-z0-9]{2,5}$/i.test(originalExt) ? originalExt.toLowerCase() : ".jpg";
  const filename = `u${userId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${safeExt}`;
  const fullPath = path.join(modImagesDir, filename);
  fs.writeFileSync(fullPath, fileBuffer);
  return path.relative(__dirname, fullPath);
}

function recordModerationLog({ userId = null, nickname = null, ip = "unknown", kind, category, detail = "", imagePath = null }) {
  const createdAt = nowIso();
  db.prepare(`
    INSERT INTO moderation_logs (user_id, nickname, ip, kind, category, detail, image_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, nickname, ip, kind, category, String(detail || "").slice(0, 500), imagePath, createdAt);

  const line = JSON.stringify({ createdAt, userId, nickname, ip, kind, category, imagePath }) + "\n";
  fs.appendFileSync(modEventsFile, line, "utf8");
}

function isIpBlocked(ip) {
  if (!ip || ip === "unknown") return null;
  const row = db.prepare("SELECT ip, reason, blocked_until FROM blocked_ips WHERE ip = ?").get(ip);
  if (!row) return null;
  if (Date.parse(row.blocked_until) <= Date.now()) {
    db.prepare("DELETE FROM blocked_ips WHERE ip = ?").run(ip);
    return null;
  }
  return row;
}

function blockIpMaxThreeMonths(ip, reason) {
  if (!ip || ip === "unknown") return null;
  const until = nowIso(THREE_MONTHS_MS);
  db.prepare(`
    INSERT INTO blocked_ips (ip, reason, blocked_until, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(ip) DO UPDATE SET
      reason = excluded.reason,
      blocked_until = excluded.blocked_until
  `).run(ip, reason, until, nowIso());
  return until;
}

function isChatMuted(user) {
  if (!user || isOwnerUser(user)) return null;
  if (!user.chat_muted_until) return null;
  const untilMs = Date.parse(user.chat_muted_until);
  if (Number.isNaN(untilMs) || untilMs <= Date.now()) {
    db.prepare("UPDATE users SET chat_muted_until = NULL, chat_mute_cycle_done = 1 WHERE id = ?").run(user.id);
    user.chat_muted_until = null;
    user.chat_mute_cycle_done = 1;
    return null;
  }
  return {
    mutedUntil: user.chat_muted_until,
    remainingMs: untilMs - Date.now()
  };
}

function applyViolationPunishment({ req, user, category, detail = "", fileBuffer = null, ext = ".jpg" }) {
  const ip = getClientIp(req);

  if (isOwnerUser(user)) {
    return { blocked: false, immune: true, category };
  }

  let savedImagePath = null;
  if (fileBuffer && Buffer.isBuffer(fileBuffer) && fileBuffer.length > 0) {
    savedImagePath = saveViolationImage(fileBuffer, ext, user ? user.id : "anon");
  }

  recordModerationLog({
    userId: user ? user.id : null,
    nickname: user ? user.nickname : null,
    ip,
    kind: savedImagePath ? "image" : "text",
    category,
    detail,
    imagePath: savedImagePath
  });

  if (!user) {
    const blockedUntil = blockIpMaxThreeMonths(ip, `Violação (${category})`);
    return { blocked: true, action: "ip_blocked", ip, blockedUntil, category };
  }

  const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id) || user;
  const currentMute = isChatMuted(fresh);

  if (currentMute) {
    return {
      blocked: true,
      action: "chat_muted",
      warnings: fresh.chat_warnings,
      mutedUntil: currentMute.mutedUntil,
      category
    };
  }

  if (Number(fresh.chat_mute_cycle_done) === 1) {
    const bannedAt = nowIso();
    const reason = `Reincidência após ban de chat de 5h (${category})`;
    db.prepare(`
      UPDATE users
      SET banned = 1, banned_at = ?, banned_reason = ?, chat_muted_until = NULL
      WHERE id = ?
    `).run(bannedAt, reason, fresh.id);

    const ipBlockedUntil = blockIpMaxThreeMonths(ip, reason);

    return {
      blocked: true,
      action: "account_closed_and_ip_blocked",
      ip,
      ipBlockedUntil,
      category
    };
  }

  const nextWarnings = Number(fresh.chat_warnings || 0) + 1;
  if (nextWarnings < 3) {
    db.prepare("UPDATE users SET chat_warnings = ? WHERE id = ?").run(nextWarnings, fresh.id);
    return {
      blocked: true,
      action: "warning",
      warnings: nextWarnings,
      maxWarnings: 3,
      category
    };
  }

  const mutedUntil = nowIso(FIVE_HOURS_MS);
  db.prepare(`
    UPDATE users
    SET chat_warnings = 0, chat_muted_until = ?, chat_mute_cycle_done = 1
    WHERE id = ?
  `).run(mutedUntil, fresh.id);

  return {
    blocked: true,
    action: "chat_muted_5h",
    warnings: 3,
    mutedUntil,
    category
  };
}

function ipBlockMiddleware(req, res, next) {
  if (req.user && isOwnerUser(req.user)) return next();
  const ip = getClientIp(req);
  const blocked = isIpBlocked(ip);
  if (blocked) {
    return res.status(403).json({
      error: "Acesso bloqueado temporariamente por violação das regras.",
      blockedUntil: blocked.blocked_until
    });
  }
  next();
}

function requireUnmutedChat(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "Faça login primeiro." });
  if (isOwnerUser(req.user)) return next();
  const mute = isChatMuted(req.user);
  if (mute) {
    return res.status(403).json({
      error: "Você está bloqueado de falar no chat por 5 horas.",
      mutedUntil: mute.mutedUntil
    });
  }
  next();
}


const ALLOWED_AI_CATEGORIES = new Set([
  "pedofilia",
  "racismo",
  "discurso_de_odio",
  "xingamento_pesado"
]);

async function callGeminiModerationModel(apiKey, model, prompt, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json"
        }
      })
    });
    if (!resp.ok) return { ok: false, status: resp.status, raw: "" };
    const data = await resp.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return { ok: true, status: resp.status, raw };
  } catch (err) {
    return { ok: false, status: 0, raw: "", error: err?.name || "error" };
  } finally {
    clearTimeout(timer);
  }
}

async function detectContextViolation(text, user = null) {
  if (user && isOwnerUser(user)) return null;
  const clean = String(text || "").trim();
  if (!clean || clean.length < 2) return null;

  const geminiKey = process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  if (!geminiKey && !openaiKey) return null;

  const prompt = [
    "Analise o contexto e a intenção real da mensagem abaixo enviada em um chat.",
    "Categorias proibidas: pedofilia, racismo, discurso_de_odio, xingamento_pesado.",
    "Bloqueie quando houver racismo, discurso de ódio, xingamento pesado ou exploração/abuso infantil explícito, implícito, irônico, metafórico, em duplo sentido, gíria, abreviação ou disfarce.",
    "Não bloqueie conversas normais, brincadeiras inofensivas ou opiniões comuns sem ataque ou discriminação.",
    "Responda APENAS com um JSON válido neste formato exato:",
    "{\"flagged\": boolean, \"category\": \"pedofilia|racismo|discurso_de_odio|xingamento_pesado|null\", \"reason\": \"motivo curto\"}",
    "Mensagem: " + JSON.stringify(clean)
  ].join("\n");

  try {
    let rawContent = "";

    if (geminiKey) {
      const configured = process.env.GEMINI_MODERATION_MODEL;
      const candidates = [
        ...(configured ? [configured] : []),
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash"
      ].filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);

      for (const model of candidates) {
        const res = await callGeminiModerationModel(geminiKey, model, prompt, 7000);
        if (res.ok && res.raw) {
          rawContent = res.raw;
          break;
        }
        if (res.status && res.status !== 503 && res.status !== 429 && res.status !== 404) {
          break;
        }
      }
    } else if (openaiKey) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const model = process.env.OPENAI_MODERATION_MODEL || "gpt-6-luna";
        const resp = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${openaiKey}`
          },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            temperature: 0,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: "Você é um classificador estrito de moderação contextual. Responda apenas JSON." },
              { role: "user", content: prompt }
            ]
          })
        });
        if (resp.ok) {
          const data = await resp.json();
          rawContent = data?.choices?.[0]?.message?.content || "";
        }
      } finally {
        clearTimeout(timer);
      }
    }

    if (!rawContent) return null;
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawContent);
    const category = typeof parsed.category === "string" ? parsed.category.trim() : null;

    if (parsed.flagged === true && category && ALLOWED_AI_CATEGORIES.has(category)) {
      return {
        category,
        source: "ai_context",
        reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 160) : "Violação contextual detectada"
      };
    }
    return null;
  } catch (_) {
    return null;
  }
}

async function evaluateTextViolation(text, user = null) {
  if (user && isOwnerUser(user)) return null;
  const localHit = detectTextViolation(text);
  if (localHit) {
    return { ...localHit, source: "static_rule" };
  }
  return await detectContextViolation(text, user);
}


async function detectSecurityThreatWithAi(summary) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  if (!geminiKey && !openaiKey) return null;

  const prompt = [
    "Analise o resumo de uma requisição HTTP em uma aplicação web e identifique se há tentativa de ataque ou abuso.",
    "Exemplos: path traversal, SQL injection, XSS, SSRF, probing de arquivos sensíveis (.env, .git, wp-admin), brute force ou flood abusivo.",
    "Não marque uso normal do site ou mensagens comuns de chat como ataque.",
    "Responda APENAS com JSON válido neste formato exato:",
    "{\"malicious\": boolean, \"severity\": \"low|medium|high\", \"reason\": \"motivo curto\"}",
    "Dados: " + JSON.stringify(summary).slice(0, 1200)
  ].join("\n");

  try {
    let rawContent = "";
    if (geminiKey) {
      const configured = process.env.GEMINI_MODERATION_MODEL;
      const candidates = [
        ...(configured ? [configured] : []),
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash"
      ].filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);
      for (const model of candidates) {
        const res = await callGeminiModerationModel(geminiKey, model, prompt, 4000);
        if (res.ok && res.raw) {
          rawContent = res.raw;
          break;
        }
        if (res.status && res.status !== 503 && res.status !== 429 && res.status !== 404) {
          break;
        }
      }
    } else if (openaiKey) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const model = process.env.OPENAI_MODERATION_MODEL || "gpt-6-luna";
        const resp = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${openaiKey}`
          },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            temperature: 0,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: "Você é um analista de segurança web. Responda apenas JSON." },
              { role: "user", content: prompt }
            ]
          })
        });
        if (resp.ok) {
          const data = await resp.json();
          rawContent = data?.choices?.[0]?.message?.content || "";
        }
      } finally {
        clearTimeout(timer);
      }
    }

    if (!rawContent) return null;
    const match = rawContent.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : rawContent);
    if (parsed.malicious === true) {
      return {
        malicious: true,
        severity: ["low", "medium", "high"].includes(parsed.severity) ? parsed.severity : "medium",
        reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 160) : "Padrão suspeito detectado pela IA"
      };
    }
    return null;
  } catch (_) {
    return null;
  }
}


async function replyChatCommandAi(question, senderUser) {
  const cleanQ = String(question || "").trim();
  const norm = cleanQ.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const nick = senderUser?.nickname || "jogador";

  if (!norm || /^(oi+|ola+|eae|eai|salve|opa|bom dia|boa tarde|boa noite)[!.?]*$/i.test(norm)) {
    return `Oi ${nick}! Como posso te ajudar hoje? Manda sua dúvida ou digite /ia ajuda.`;
  }
  if (/^(ajuda|help|comandos|menu)[!.?]*$/i.test(norm)) {
    return "Use /ia <sua dúvida> para falar comigo no chat. Respeite as regras da loja e do chat!";
  }
  if (/^(regras|regra)[!.?]*$/i.test(norm)) {
    return "Mantenha o respeito no chat, nada de spam, ofensas ou conteúdo proibido.";
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (!geminiKey) {
    return "IA offline no momento (GEMINI_API_KEY não configurada).";
  }

  const prompt = [
    "Responda em 1 frase curta em pt-BR (máx 150 caracteres), direto ao ponto, sem markdown nem JSON.",
    "Contexto: chat da Lojinha FF (MAGUINHO CHEATS). Usuário: " + nick,
    "Pergunta: " + cleanQ
  ].join("\n");

  const configured = process.env.GEMINI_MODEL || process.env.GEMINI_MODERATION_MODEL;
  const models = [
    configured || "gemini-3.5-flash-lite",
    "gemini-3.5-flash-lite"
  ].filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);

  for (const model of models) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4200);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 90
          }
        })
      });
      if (!resp.ok) continue;
      const data = await resp.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const txt = String(raw)
        .replace(/^```[a-z]*\s*/i, "")
        .replace(/```$/i, "")
        .replace(/^["']|["']$/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (txt) return txt.slice(0, 190);
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }
  }

  return "Estou com instabilidade agora, tenta perguntar de novo em alguns segundos!";
}

module.exports = {
  FIVE_HOURS_MS,
  THREE_MONTHS_MS,
  getClientIp,
  isOwnerUser,
  detectTextViolation,
  detectContextViolation,
  detectSecurityThreatWithAi,
  replyChatCommandAi,
  evaluateTextViolation,
  detectImageViolation,
  applyViolationPunishment,
  ipBlockMiddleware,
  requireUnmutedChat
};
