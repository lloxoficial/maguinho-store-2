const readline = require("readline");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const db = require("./db");

const NICKS = ["Maguinho___01", "MAGUINHO CHEATS"];

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: true
});

let muted = false;
rl._writeToOutput = s => {
  if (!muted || s.includes("\n")) rl.output.write(s);
};

function ask(q, hidden) {
  return new Promise(resolve => {
    rl.question(q, answer => {
      muted = false;
      resolve(answer);
    });
    muted = !!hidden;
  });
}

(async () => {
  if (typeof db.init === "function") {
    await db.init();
  }

  if (await db.prepare("SELECT id FROM users WHERE role = 'owner'").get()) {
    console.log("Ja existe uma conta OWNER. Nada foi alterado.");
    rl.close();
    process.exit(0);
  }

  console.log("1) " + NICKS[0]);
  console.log("2) " + NICKS[1]);
  const choice = (await ask("Escolha 1 ou 2: ")).trim();
  const nick = NICKS[Number(choice) - 1];

  if (!nick) {
    console.log("Opcao invalida.");
    rl.close();
    process.exit(1);
  }

  const pass = await ask("Crie sua senha (minimo 10 caracteres): ", true);
  const pass2 = await ask("Repita a senha: ", true);
  rl.close();

  if (pass.length < 10 || Buffer.byteLength(pass, "utf8") > 72) {
    console.log("Senha invalida: use de 10 caracteres ate 72 bytes.");
    process.exit(1);
  }
  if (pass !== pass2) {
    console.log("As senhas nao conferem.");
    process.exit(1);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const hash = await bcrypt.hash(pass, 12);

  await db.prepare(
    "INSERT INTO users (id, nickname, name, password_hash, role, created_at, display_since) VALUES (?, ?, ?, ?, 'owner', ?, '1961-02-11')"
  ).run(id, nick, nick, hash, now);

  const moved = (await db
    .prepare("UPDATE products SET seller_id = ? WHERE seller_id IS NULL")
    .run(id)).changes;

  await db.prepare(
    "INSERT INTO audit_log (actor_id, action, target, at) VALUES (?, 'owner_created', ?, ?)"
  ).run(id, id, now);

  console.log("Conta OWNER criada: " + nick);
  console.log("Produtos antigos passados pra voce: " + moved);
})();
