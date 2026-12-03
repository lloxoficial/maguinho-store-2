const fs = require("fs");
const path = require("path");
const db = require("./db");

const read = f =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "data", f), "utf8"));

const users = read("users.json");
const products = read("products.json");
const now = new Date().toISOString();

const insUser = db.prepare(
  "INSERT OR IGNORE INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)"
);
const insProduct = db.prepare(
  "INSERT OR IGNORE INTO products (id, name, price, buy_url, image, published_at) VALUES (?, ?, ?, ?, ?, ?)"
);

let u = 0, p = 0;

db.exec("BEGIN");
try {
  for (const x of users) {
    u += Number(insUser.run(x.id, x.name, x.email, x.passwordHash, x.createdAt).changes);
  }
  for (const x of products) {
    p += Number(insProduct.run(x.id, x.name, x.price, x.buyUrl, x.image || "", now).changes);
  }
  db.exec("COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}

const cu = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
const cp = db.prepare("SELECT COUNT(*) AS n FROM products").get().n;
console.log("Migrados agora -> usuarios:", u, "| produtos:", p);
console.log("Total no banco -> usuarios:", cu, "| produtos:", cp);
