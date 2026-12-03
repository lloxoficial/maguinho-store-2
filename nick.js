function normalize(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/[^a-z]/g, "");
}

function validateClientNick(raw) {
  const nick = String(raw || "").trim().replace(/\s+/g, " ");

  if (normalize(nick).includes("maguinho")) {
    return {
      ok: false,
      blocked: true,
      error: "Esse nickname não está disponível. Escolha outro nome de usuário."
    };
  }
  if (!/^[A-Za-z0-9 ]+$/.test(nick)) {
    return { ok: false, error: "Use só letras, números e espaços, sem acentos." };
  }
  if (nick.length < 3 || nick.length > 11) {
    return { ok: false, error: "O nickname deve ter de 3 a 11 caracteres." };
  }
  return { ok: true, nick };
}

module.exports = { validateClientNick, normalize };
