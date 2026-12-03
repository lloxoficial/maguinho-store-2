const db = require("./db");
const fs = require("fs");

// Cria pasta de avatares
fs.mkdirSync("public/uploads/avatars", { recursive: true });

// Adiciona colunas se não existirem
const cols = db.prepare("PRAGMA table_info(users)").all().map(c => c.name);

if (!cols.includes("avatar")) {
  db.exec("ALTER TABLE users ADD COLUMN avatar TEXT");
  console.log("Coluna avatar adicionada");
}
if (!cols.includes("bio")) {
  db.exec("ALTER TABLE users ADD COLUMN bio TEXT");
  console.log("Coluna bio adicionada");
}

console.log("Migrate profile OK");
