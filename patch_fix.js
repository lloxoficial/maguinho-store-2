const fs = require("fs");

function patch(file, steps) {
  let s = fs.readFileSync(file, "utf8");
  for (const [name, from, to] of steps) {
    const next = s.replace(from, () => to);
    console.log((next !== s ? "OK     " : "FALHOU ") + file + " → " + name);
    s = next;
  }
  fs.writeFileSync(file, s);
}

// ========== index.html ==========
patch("public/index.html", [
  // Força botão Perfil da barra inferior
  [
    "Perfil barra inferior",
    /<a href="[^"]*">\s*<i class="ico" style="--i:url\(\/icons\/user\.svg\)"><\/i>\s*Perfil\s*<\/a>/,
    `<a href="/entrar.html">
    <i class="ico" style="--i:url(/icons/user.svg)"></i>Perfil
  </a>`
  ],
  // Marca do header
  [
    "Marca header",
    /<div class="brand">[\s\S]*?<\/div>/,
    `<div class="brand"><i class="ico" style="--i:url(/icons/shopping-cart.svg)"></i> lojinha FF</div>`
  ],
  // Topbar
  [
    "Topbar",
    /<span>MAGUINHO STORE<\/span>/,
    `<span>lojinha FF</span>`
  ],
  // Rodapé
  [
    "Rodapé",
    /<h3>MAGUINHO STORE<\/h3>/,
    `<h3>lojinha FF</h3>`
  ],
  [
    "Copyright",
    /© 2026 Maguinho Store/,
    `© 2026 lojinha FF`
  ]
]);

// ========== entrar.html ==========
patch("public/entrar.html", [
  // Marca
  [
    "Marca entrar",
    /<div class="brand">[\s\S]*?<\/div>/,
    `<div class="brand"><i class="ico" style="--i:url(/icons/shopping-cart.svg)"></i> lojinha FF</div>`
  ],
  // Coroa do OWNER (mais limpa)
  [
    "Coroa OWNER",
    /const OWNER_CROWN = `[\s\S]*?`;/,
    `const OWNER_CROWN = \`<i class="ico crown-gold" style="--i:url(/icons/crown.svg);width:56px;height:56px"></i>\`;`
  ],
  // Coroa VIP
  [
    "Coroa VIP",
    /const VIP_CROWN = `[\s\S]*?`;/,
    `const VIP_CROWN = \`<i class="ico" style="--i:url(/icons/crown.svg);width:28px;height:28px;color:#E0A82E"></i>\`;`
  ]
]);
