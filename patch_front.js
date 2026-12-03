const fs = require("fs");

function patch(file, steps) {
  let s = fs.readFileSync(file, "utf8");
  for (const [name, from, to] of steps) {
    const next = s.replace(from, () => to);
    console.log((next !== s ? "OK     " : "FALHOU ") + file + " -> " + name);
    s = next;
  }
  fs.writeFileSync(file, s);
}

patch("public/index.html", [
  [
    "Chat na barra",
    /<a href="#suporte">\s*<i class="ico" style="--i:url\(\/icons\/life-buoy\.svg\)"><\/i>Suporte/,
    '<a href="/chat.html">\n    <i class="ico" style="--i:url(/icons/message-circle.svg)"></i>Chat\n  </a>\n  <a href="#suporte">\n    <i class="ico" style="--i:url(/icons/life-buoy.svg)"></i>Suporte'
  ],
  [
    "Chat no menu",
    '<a href="/entrar.html">Entrar / Minha conta</a>',
    '<a href="/chat.html">Chat global</a>\n  <a href="/entrar.html">Entrar / Minha conta</a>'
  ],
  [
    "Contar clique",
    'window.open(product.buyUrl, "_blank", "noopener,noreferrer");',
    'fetch("/api/products/" + encodeURIComponent(product.id) + "/click", { method: "POST" }).catch(() => {});\n      window.open(product.buyUrl, "_blank", "noopener,noreferrer");'
  ],
  [
    "Aviso no rodapé",
    "<small>© 2026 Maguinho Store</small>",
    "<small>© 2026 Maguinho Store</small>\n  <br><small>Por segurança, registramos o IP e o dispositivo de quem acessa o site.</small>"
  ]
]);

patch("public/entrar.html", [
  [
    "CSS das abas",
    "</head>",
    '<link rel="stylesheet" href="/pages.css">\n</head>'
  ],
  [
    "Abas no perfil",
    '<section id="profile" class="hidden">',
    '<section id="profile" class="hidden">\n<div class="tabs">\n<a href="/entrar.html" class="on">Perfil</a>\n<a href="/info.html">Informações</a>\n<a href="/logs.html" id="tabLogs" class="hidden">Logs</a>\n</div>'
  ],
  [
    "Mostrar aba Logs ao dono",
    '$("pBadge").innerHTML = u.isOwner ? BADGE : "";',
    '$("pBadge").innerHTML = u.isOwner ? BADGE : "";\n    $("tabLogs").classList.toggle("hidden", !u.isOwner);'
  ]
]);
