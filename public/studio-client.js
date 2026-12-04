(() => {
  if (window.__MAGUINHO_STUDIO_LOADED__) return;
  window.__MAGUINHO_STUDIO_LOADED__ = true;

  const PAGE_KEY = location.pathname === "/" ? "/index.html" : location.pathname;
  let studioState = { pages: {}, globalCss: "", globalJs: "" };
  let canEdit = false;
  let inspectMode = false;
  let selectedEl = null;
  let selectedSelector = "";
  let panelOpen = false;

  function ensurePageBucket(pageKey) {
    if (!studioState.pages) studioState.pages = {};
    if (!studioState.pages[pageKey]) {
      studioState.pages[pageKey] = { patches: {}, additions: [] };
    }
    if (!studioState.pages[pageKey].patches) studioState.pages[pageKey].patches = {};
    if (!Array.isArray(studioState.pages[pageKey].additions)) studioState.pages[pageKey].additions = [];
    return studioState.pages[pageKey];
  }

  function getUniqueSelector(el) {
    if (!el || el === document.body || el === document.documentElement) return "body";
    if (el.dataset && el.dataset.studioBlockId) {
      return `[data-studio-block-id="${el.dataset.studioBlockId}"]`;
    }
    if (el.id && !el.id.startsWith("mg-studio")) {
      return `#${CSS.escape(el.id)}`;
    }
    const parts = [];
    let curr = el;
    while (curr && curr !== document.body && curr.nodeType === 1) {
      let part = curr.tagName.toLowerCase();
      if (curr.id && !curr.id.startsWith("mg-studio")) {
        part = `#${CSS.escape(curr.id)}`;
        parts.unshift(part);
        break;
      }
      const parent = curr.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((c) => c.tagName === curr.tagName);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(curr) + 1;
          part += `:nth-of-type(${idx})`;
        }
      }
      parts.unshift(part);
      curr = parent;
    }
    return parts.join(" > ");
  }

  function applyPatchToElement(el, patch) {
    if (!el || !patch) return;
    if (patch.html !== undefined && patch.html !== null) {
      el.innerHTML = patch.html;
    } else if (patch.text !== undefined && patch.text !== null) {
      el.textContent = patch.text;
    }

    if (patch.iconUrl) {
      if (el.tagName === "IMG") {
        el.src = patch.iconUrl;
      } else if (el.classList.contains("ico") || el.querySelector(".ico")) {
        const targetIco = el.classList.contains("ico") ? el : el.querySelector(".ico");
        targetIco.style.backgroundImage = `url("${patch.iconUrl}")`;
        targetIco.style.backgroundSize = "contain";
        targetIco.style.backgroundRepeat = "no-repeat";
        targetIco.style.backgroundPosition = "center";
        targetIco.style.backgroundColor = "transparent";
        targetIco.style.webkitMaskImage = "none";
        targetIco.style.maskImage = "none";
      } else {
        el.style.backgroundImage = `url("${patch.iconUrl}")`;
        el.style.backgroundSize = "cover";
        el.style.backgroundPosition = "center";
      }
    }

    if (patch.styles && typeof patch.styles === "object") {
      for (const [k, v] of Object.entries(patch.styles)) {
        if (v !== "" && v !== null && v !== undefined) {
          el.style[k] = v;
        }
      }
    }

    if (patch.hidden === true) {
      el.style.display = "none";
    } else if (patch.hidden === false && el.style.display === "none") {
      el.style.display = "";
    }
  }

  function renderAdditions(pageBucket) {
    document.querySelectorAll("[data-studio-block-id]").forEach((n) => n.remove());
    for (const item of pageBucket.additions) {
      const wrapper = document.createElement("div");
      wrapper.dataset.studioBlockId = item.id;
      wrapper.innerHTML = item.html || "";
      if (item.styles) Object.assign(wrapper.style, item.styles);

      const anchor = item.anchorSelector ? document.querySelector(item.anchorSelector) : null;
      const pos = item.position || "append-body";

      if (anchor && pos === "before") {
        anchor.parentNode.insertBefore(wrapper, anchor);
      } else if (anchor && pos === "after") {
        anchor.parentNode.insertBefore(wrapper, anchor.nextSibling);
      } else if (anchor && pos === "inside") {
        anchor.appendChild(wrapper);
      } else if (pos === "prepend-body") {
        document.body.insertBefore(wrapper, document.body.firstChild);
      } else {
        document.body.appendChild(wrapper);
      }
    }
  }

  function applyAllCustomizations() {
    let styleTag = document.getElementById("mg-studio-global-css");
    if (!styleTag) {
      styleTag = document.createElement("style");
      styleTag.id = "mg-studio-global-css";
      document.head.appendChild(styleTag);
    }
    styleTag.textContent = studioState.globalCss || "";

    const bucket = ensurePageBucket(PAGE_KEY);
    renderAdditions(bucket);

    for (const [selector, patch] of Object.entries(bucket.patches)) {
      try {
        const el = document.querySelector(selector);
        if (el) applyPatchToElement(el, patch);
      } catch {}
    }

    if (studioState.globalJs && !window.__MG_STUDIO_JS_RAN__) {
      window.__MG_STUDIO_JS_RAN__ = true;
      try {
        const sanitizedJs = String(studioState.globalJs).replace(/\b(?:window\.)?location\.reload\s*\(\s*\)/gi, "/* blocked reload */");
        new Function(sanitizedJs)();
      } catch (err) {
        console.error("[Studio JS]", err);
      }
    }
  }

  async function persistState(toastMsg = "Salvo no site!") {
    const res = await fetch("/api/studio/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ state: studioState })
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || "Erro ao salvar alterações.");
      return false;
    }
    studioState = data.state;
        if (!isSafeMode()) applyAllCustomizations();
    showToast(toastMsg);
    return true;
  }

  function showToast(msg) {
    let t = document.getElementById("mg-studio-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "mg-studio-toast";
      Object.assign(t.style, {
        position: "fixed",
        bottom: "82px",
        right: "16px",
        background: "#16a34a",
        color: "#fff",
        padding: "10px 14px",
        borderRadius: "10px",
        fontSize: "13px",
        fontWeight: "600",
        zIndex: "2147483647",
        boxShadow: "0 8px 24px rgba(0,0,0,.45)"
      });
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = "block";
    clearTimeout(t._timer);
    t._timer = setTimeout(() => { t.style.display = "none"; }, 2400);
  }

  // Interpreta comandos em linguagem natural para alterar o site sem precisar escrever código
  function interpretNaturalPrompt(rawPrompt) {
    const p = String(rawPrompt || "").trim();
    const low = p.toLowerCase();
    const actions = [];
    const replies = [];
    const bucket = ensurePageBucket(PAGE_KEY);
    const targetSel = selectedSelector || "h1, .brand, body";

    // Cor
    const colorMap = {
      vermelho: "#ef4444", vermelho_escuro: "#991b1b", azul: "#3b82f6",
      verde: "#22c55e", amarelo: "#eab308", laranja: "#ff6a00",
      roxo: "#a855f7", rosa: "#ec4899", branco: "#ffffff", preto: "#0b0c10",
      cinza: "#9ca3af", dourado: "#f59e0b"
    };

    let matchedColor = null;
    for (const [k, hex] of Object.entries(colorMap)) {
      if (low.includes(k)) { matchedColor = hex; break; }
    }
    const hexMatch = p.match(/#[0-9a-fA-F]{3,8}\b/);
    if (hexMatch) matchedColor = hexMatch[0];

    if (matchedColor && (low.includes("fundo") || low.includes("bg") || low.includes("background"))) {
      actions.push({ type: "patch", selector: selectedSelector || "body", styles: { background: matchedColor } });
      replies.push(`Fundo alterado para ${matchedColor}.`);
    } else if (matchedColor && (low.includes("letra") || low.includes("texto") || low.includes("cor"))) {
      actions.push({ type: "patch", selector: targetSel, styles: { color: matchedColor } });
      replies.push(`Cor da letra alterada para ${matchedColor}.`);
    }

    // Tamanho da letra
    const pxMatch = low.match(/(\d{1,3})\s*px/);
    if (pxMatch) {
      actions.push({ type: "patch", selector: targetSel, styles: { fontSize: `${pxMatch[1]}px` } });
      replies.push(`Tamanho ajustado para ${pxMatch[1]}px.`);
    }

    // Mudar texto / título
    const textMatch = p.match(/(?:muda(?:r)?|troca(?:r)?|altera(?:r)?|coloca(?:r)?)\s+(?:o\s+)?(?:texto|titulo|título|nome|frase)?\s*(?:para|pra|:)\s*(.+)$/i);
    if (textMatch && !low.includes("fundo") && !low.includes("cor") && !low.includes("letra")) {
      const novoTexto = textMatch[1].trim();
      const sel = selectedSelector || (document.querySelector("h1") ? "h1" : ".brand");
      actions.push({ type: "patch", selector: sel, text: novoTexto });
      replies.push(`Texto alterado para "${novoTexto}".`);
    }

    // Ocultar / mostrar
    if (low.includes("esconde") || low.includes("oculta") || low.includes("some com")) {
      if (selectedSelector) {
        actions.push({ type: "patch", selector: selectedSelector, hidden: true });
        replies.push("Item selecionado ocultado.");
      } else {
        replies.push("Toque em um item no site antes de pedir para esconder.");
      }
    } else if (low.includes("mostra") || low.includes("exibe") || low.includes("reaparece")) {
      if (selectedSelector) {
        actions.push({ type: "patch", selector: selectedSelector, hidden: false });
        replies.push("Item selecionado exibido novamente.");
      }
    }

    // Criar botão
    const btnMatch = low.match(/(?:cria|adiciona|coloca)\s+(?:um\s+)?bot[aã]o(?:\s+chamado|\s+escrito|\s+com\s+nome)?\s+["']?([^"'\n]+?)["']?(?:\s+(?:indo\s+para|link|para)\s+(\S+))?$/i);
    if (btnMatch) {
      const label = btnMatch[1].trim();
      const href = (btnMatch[2] || "#").trim();
      actions.push({
        type: "add",
        position: "append-body",
        html: `<div style="margin:12px;text-align:center;"><a href="${href}" style="display:inline-block;padding:12px 18px;background:#ff6a00;color:#fff;font-weight:800;border-radius:12px;text-decoration:none;">${label}</a></div>`
      });
      replies.push(`Botão "${label}" adicionado!`);
    }

    // Criar banner
    const bannerMatch = low.match(/(?:cria|adiciona|coloca)\s+(?:um\s+)?banner(?:\s+(?:avisando|dizendo|com|de|:))?\s+(.+)$/i);
    if (bannerMatch && actions.length === 0) {
      const msg = bannerMatch[1].trim();
      actions.push({
        type: "add",
        position: "prepend-body",
        html: `<div style="margin:10px;padding:12px 14px;background:#1e2029;border-left:4px solid #ff6a00;color:#fff;border-radius:10px;font-weight:700;">${msg}</div>`
      });
      replies.push(`Banner "${msg}" adicionado no topo!`);
    }

    // CSS ou JS direto
    if (low.startsWith("css:") || low.includes("aplica css")) {
      const cssPart = p.replace(/^.*?(?:css:|aplica css)\s*/i, "").trim();
      if (cssPart) {
        actions.push({ type: "css", css: cssPart });
        replies.push("CSS global aplicado!");
      }
    }
    if (low.startsWith("js:") || low.includes("roda js") || low.includes("aplica js")) {
      const jsPart = p.replace(/^.*?(?:js:|roda js|aplica js)\s*/i, "").trim();
      if (jsPart) {
        actions.push({ type: "js", js: jsPart });
        replies.push("JS global aplicado!");
      }
    }

    if (replies.length === 0) {
      replies.push(
        "Entendi o pedido! Dica: toque em um item com '🎯 Tocar no Site' e diga algo como 'muda o texto para VIP', 'cor laranja', 'fundo preto', 'tamanho 22px', 'esconde', 'cria um botão Chat indo para /chat.html' ou 'cria um banner Aviso importante'."
      );
    }

    return {
      reply: replies.join(" "),
      actions,
      bucket
    };
  }

  function runStudioActions(actions) {
    const bucket = ensurePageBucket(PAGE_KEY);
    for (const act of actions || []) {
      if (!act || !act.type) continue;
      if (act.type === "patch" && act.selector) {
        const prev = bucket.patches[act.selector] || {};
        bucket.patches[act.selector] = {
          ...prev,
          ...(act.text !== undefined ? { text: act.text, html: undefined } : {}),
          ...(act.html !== undefined ? { html: act.html } : {}),
          ...(act.iconUrl !== undefined ? { iconUrl: act.iconUrl } : {}),
          ...(act.hidden !== undefined ? { hidden: act.hidden } : {}),
          styles: { ...(prev.styles || {}), ...(act.styles || {}) }
        };
      } else if (act.type === "add" && act.html) {
        bucket.additions.push({
          id: "ai_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
          position: act.position || "append-body",
          anchorSelector: act.anchorSelector || selectedSelector || "",
          html: act.html
        });
      } else if (act.type === "css" && act.css) {
        studioState.globalCss = (studioState.globalCss ? studioState.globalCss + "\n" : "") + act.css;
      } else if (act.type === "js" && act.js) {
        studioState.globalJs = (studioState.globalJs ? studioState.globalJs + "\n" : "") + act.js;
        window.__MG_STUDIO_JS_RAN__ = false;
      }
    }
  }

  function buildCreatorUI() {
    ["mg-studio-ui-style", "mg-studio-fab", "mg-studio-drawer"].forEach((id) => {
      const old = document.getElementById(id);
      if (old && old.parentNode) old.parentNode.removeChild(old);
    });

    const uiStyle = document.createElement("style");
    uiStyle.id = "mg-studio-ui-style";
    uiStyle.textContent = `
      #mg-studio-fab {
        position: fixed;
        right: 16px;
        bottom: 18px;
        z-index: 2147483646;
        display: flex;
        align-items: center;
        gap: 8px;
        background: linear-gradient(135deg, #ff5500, #ff9900);
        color: #fff;
        border: 2px solid rgba(255,255,255,0.28);
        border-radius: 999px;
        padding: 11px 16px;
        font-family: system-ui, sans-serif;
        font-size: 13px;
        font-weight: 800;
        cursor: pointer;
        box-shadow: 0 10px 28px rgba(255,85,0,0.45);
      }
      #mg-studio-fab svg { width: 18px; height: 18px; }
      .mg-studio-hover-outline {
        outline: 2px dashed #ff9900 !important;
        outline-offset: 2px !important;
        cursor: crosshair !important;
      }
      .mg-studio-selected-outline {
        outline: 3px solid #22c55e !important;
        outline-offset: 2px !important;
      }
      #mg-studio-drawer {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        max-height: 80vh;
        overflow-y: auto;
        background: #121318;
        color: #f4f4f6;
        border-top: 2px solid #ff6a00;
        border-radius: 18px 18px 0 0;
        z-index: 2147483647;
        padding: 14px;
        font-family: system-ui, sans-serif;
        box-shadow: 0 -14px 40px rgba(0,0,0,0.75);
        display: none;
      }
      #mg-studio-drawer.open { display: block; }
      .mgs-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
      .mgs-tabs { display: flex; gap: 6px; overflow-x: auto; margin-bottom: 12px; padding-bottom: 4px; }
      .mgs-tab {
        background: #1e2028; color: #ccc; border: 1px solid #323544;
        padding: 7px 11px; border-radius: 9px; font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap;
      }
      .mgs-tab.active { background: #ff6a00; color: #fff; border-color: #ff6a00; }
      .mgs-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; flex: 1; min-width: 130px; }
      .mgs-field label { font-size: 11px; color: #a1a1aa; font-weight: 700; text-transform: uppercase; }
      .mgs-input, .mgs-textarea, .mgs-select {
        background: #1b1d24; color: #fff; border: 1px solid #343746;
        border-radius: 9px; padding: 9px 10px; font-size: 13px; width: 100%; box-sizing: border-box;
      }
      .mgs-textarea { min-height: 84px; font-family: monospace; }
      .mgs-btn {
        background: #262934; color: #fff; border: 1px solid #3c4052;
        padding: 9px 13px; border-radius: 9px; font-size: 12px; font-weight: 700; cursor: pointer;
      }
      .mgs-btn.primary { background: #ff6a00; border-color: #ff6a00; }
      .mgs-btn.green { background: #16a34a; border-color: #16a34a; }
      .mgs-btn.danger { background: #dc2626; border-color: #dc2626; }
      .mgs-badge { background: #232632; padding: 4px 8px; border-radius: 6px; font-size: 11px; color: #fbbf24; word-break: break-all; }
      .mgs-ai-log {
        background: #181a22; border: 1px solid #2d3040; border-radius: 10px;
        padding: 10px; max-height: 170px; overflow-y: auto; font-size: 12px; margin-bottom: 10px;
      }
      .mgs-ai-msg { margin-bottom: 8px; line-height: 1.4; }
      .mgs-ai-msg.me { color: #93c5fd; }
      .mgs-ai-msg.bot { color: #86efac; }
      /* mgs-theme-v2 */
      #mg-studio-fab { background: linear-gradient(135deg, #7c3aed, #06b6d4); box-shadow: 0 10px 28px rgba(124,58,237,0.5); }
      #mg-studio-drawer {
        background: linear-gradient(180deg, #14122b, #0d0e18);
        border-top: 2px solid #7c3aed;
        box-shadow: 0 -14px 40px rgba(0,0,0,0.75), 0 -2px 26px rgba(124,58,237,0.35);
      }
      #mg-studio-drawer strong { color: #c4b5fd !important; }
      .mgs-tab { background: #1a1930; border-color: #3b3868; color: #c9c7e8; }
      .mgs-tab.active { background: linear-gradient(135deg, #7c3aed, #06b6d4); border-color: transparent; color: #fff; }
      .mgs-btn { background: #23223f; border-color: #3b3868; }
      .mgs-btn.primary { background: linear-gradient(135deg, #7c3aed, #06b6d4); border-color: transparent; }
      .mgs-input, .mgs-textarea, .mgs-select { background: #15142a; border-color: #3b3868; }
      .mgs-input:focus, .mgs-textarea:focus, .mgs-select:focus { outline: none; border-color: #06b6d4; box-shadow: 0 0 0 3px rgba(6,182,212,0.2); }
      .mgs-badge { background: #1f1d3a; color: #67e8f9; }
      .mgs-ai-log { background: #0f0f1d; border-color: #2f2d57; display: flex; flex-direction: column; }
      .mgs-ai-msg { max-width: 88%; padding: 8px 11px; border-radius: 14px; }
      .mgs-ai-msg.me { align-self: flex-end; background: #1e3a5f; color: #dbeafe; border-bottom-right-radius: 4px; }
      .mgs-ai-msg.bot { align-self: flex-start; background: #1f1b3d; color: #e9e5ff; border: 1px solid #3b3868; border-bottom-left-radius: 4px; }
    `;
    document.head.appendChild(uiStyle);

    const fab = document.createElement("button");
    fab.id = "mg-studio-fab";
    fab.type = "button";
    fab.title = "Editor Mestre — MAGUINHO CHEATS";
    fab.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
        <path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>
      </svg>
      <span>Studio</span>
    `;
    document.body.appendChild(fab);

    const drawer = document.createElement("div");
    drawer.id = "mg-studio-drawer";
    drawer.innerHTML = `
      <div class="mgs-row" style="justify-content:space-between;">
        <div style="display:flex;align-items:center;gap:8px;">
          <strong style="font-size:15px;color:#ff8c24;">✨ Studio MAGUINHO CHEATS</strong>
          <span class="mgs-badge">${PAGE_KEY}</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="mgs-btn" id="mgs-toggle-inspect">🎯 Tocar no Site</button>
          <button type="button" class="mgs-btn" id="mgs-undo">↩️ Desfazer</button>
          <button type="button" class="mgs-btn" id="mgs-safe-toggle">🛡️ Seguro</button>
          <button type="button" class="mgs-btn danger" id="mgs-close">✕</button>
        </div>
      </div>

      <div class="mgs-tabs">
        <button type="button" class="mgs-tab active" data-tab="ai">✨ IA Criadora</button>
        <button type="button" class="mgs-tab" data-tab="edit">✏️ Editar Item</button>
        <button type="button" class="mgs-tab" data-tab="add">➕ Adicionar Coisas</button>
        <button type="button" class="mgs-tab" data-tab="code">🧬 CSS / JS Livre</button>
        <button type="button" class="mgs-tab" data-tab="manage">🗂️ Gerenciar</button>
        <button type="button" class="mgs-tab" data-tab="logs">📊 Logs</button>
        <button type="button" class="mgs-tab" data-tab="alerts">🚨 Alertas</button>
      </div>

      <div id="mgs-pane-ai">
        <div class="mgs-ai-log" id="mgs-ai-history">
          <div class="mgs-ai-msg bot"><strong>IA:</strong> Fala MAGUINHO CHEATS! Só mandar o que você quer mudar no site ou checar na moderação (sem precisar de key para comandos visuais).</div>
        </div>
        <div class="mgs-field">
          <label>Fale ou digite o comando para a IA</label>
          <input type="text" class="mgs-input" id="mgs-ai-input" placeholder="Ex: muda o texto para LOJINHA FF VIP, cor laranja, cria um botão...">
        </div>
        <div class="mgs-row">
          <button type="button" class="mgs-btn primary" id="mgs-ai-send">✨ Executar na IA</button>
          <button type="button" class="mgs-btn" id="mgs-ai-mod">🛡️ Ver Moderação</button>
        </div>
      </div>

      <div id="mgs-pane-edit" style="display:none;">
        <div class="mgs-row">
          <span style="font-size:12px;color:#aaa;">Selecionado:</span>
          <span class="mgs-badge" id="mgs-sel-label">Nenhum (clique em "🎯 Tocar no Site" e toque em algo)</span>
        </div>

        <div class="mgs-field">
          <label>Texto / Conteúdo HTML do item</label>
          <textarea class="mgs-textarea" id="mgs-edit-html" placeholder="Digite o novo texto ou HTML..."></textarea>
        </div>

        <div class="mgs-row">
          <div class="mgs-field">
            <label>Trocar Ícone / Emoji por PNG da Galeria</label>
            <input type="file" accept="image/*" class="mgs-input" id="mgs-upload-icon">
          </div>
          <div class="mgs-field">
            <label>Ou colar URL de imagem/PNG</label>
            <input type="text" class="mgs-input" id="mgs-icon-url" placeholder="/uploads/studio/...">
          </div>
        </div>

        <div class="mgs-row">
          <div class="mgs-field">
            <label>Fonte (Letras)</label>
            <select class="mgs-select" id="mgs-font-family">
              <option value="">Padrão do site</option>
              <option value="'Arial Black', Impact, sans-serif">Impact / Gamer Pesada</option>
              <option value="'Trebuchet MS', sans-serif">Trebuchet Moderna</option>
              <option value="'Courier New', monospace">Monospace / Hacker</option>
              <option value="Georgia, serif">Serif Clássica</option>
              <option value="system-ui, -apple-system, sans-serif">System UI Limpa</option>
            </select>
          </div>
          <div class="mgs-field">
            <label>Tamanho da Letra (px)</label>
            <input type="number" class="mgs-input" id="mgs-font-size" placeholder="Ex: 18">
          </div>
          <div class="mgs-field">
            <label>Cor da Letra</label>
            <input type="color" class="mgs-input" id="mgs-color" value="#ffffff" style="height:38px;padding:3px;">
          </div>
          <div class="mgs-field">
            <label>Cor de Fundo</label>
            <input type="text" class="mgs-input" id="mgs-bg" placeholder="Ex: #ff5500 ou transparent">
          </div>
        </div>

        <div class="mgs-row">
          <div class="mgs-field">
            <label>Borda Arredondada (px)</label>
            <input type="number" class="mgs-input" id="mgs-radius" placeholder="Ex: 12">
          </div>
          <div class="mgs-field">
            <label>Largura (ex: 32px ou 100%)</label>
            <input type="text" class="mgs-input" id="mgs-width" placeholder="Ex: 28px">
          </div>
          <div class="mgs-field">
            <label>Altura (ex: 32px)</label>
            <input type="text" class="mgs-input" id="mgs-height" placeholder="Ex: 28px">
          </div>
        </div>

        <div class="mgs-row">
          <button type="button" class="mgs-btn green" id="mgs-apply-edit">💾 Salvar Alteração</button>
          <button type="button" class="mgs-btn" id="mgs-hide-el">👁️ Ocultar Item</button>
          <button type="button" class="mgs-btn danger" id="mgs-reset-el">↩️ Restaurar Item</button>
        </div>
      </div>

      <div id="mgs-pane-add" style="display:none;">
        <div class="mgs-row">
          <div class="mgs-field">
            <label>Tipo de Elemento</label>
            <select class="mgs-select" id="mgs-add-type">
              <option value="banner">Banner / Card Destaque</option>
              <option value="button">Botão com Link</option>
              <option value="image">Imagem / PNG da Galeria</option>
              <option value="html">HTML / Widget Livre (Infinitas Possibilidades)</option>
              <option value="promo">🔥 Promoção (card chamativo)</option>
              <option value="whatsapp">💬 Botão WhatsApp</option>
              <option value="aviso">⚠️ Faixa de aviso</option>
              <option value="rodape">📄 Rodapé</option>
            </select>
          </div>
          <div class="mgs-field">
            <label>Onde Inserir</label>
            <select class="mgs-select" id="mgs-add-pos">
              <option value="prepend-body">Topo da Página</option>
              <option value="append-body">Final da Página</option>
              <option value="before">Antes do Item Selecionado</option>
              <option value="after">Depois do Item Selecionado</option>
              <option value="inside">Dentro do Item Selecionado</option>
            </select>
          </div>
        </div>

        <div class="mgs-row">
          <div class="mgs-field">
            <label>Título / Texto</label>
            <input type="text" class="mgs-input" id="mgs-add-title" placeholder="Ex: 🔥 PROMOÇÃO RELÂMPAGO">
          </div>
          <div class="mgs-field">
            <label>Link (opcional)</label>
            <input type="text" class="mgs-input" id="mgs-add-link" placeholder="Ex: /chat.html ou https://...">
          </div>
        </div>

        <div class="mgs-row">
          <div class="mgs-field">
            <label>Upload de Imagem/PNG da Galeria (opcional)</label>
            <input type="file" accept="image/*" class="mgs-input" id="mgs-add-file">
          </div>
        </div>

        <div class="mgs-field">
          <label>HTML Customizado (se escolher HTML Livre ou quiser personalizar tudo)</label>
          <textarea class="mgs-textarea" id="mgs-add-raw-html" placeholder="<div style='padding:14px;background:#ff5500;color:#fff;border-radius:12px;'>Seu conteúdo aqui...</div>"></textarea>
        </div>

        <button type="button" class="mgs-btn green" id="mgs-btn-insert">➕ Inserir e Salvar no Site</button>
      </div>

      <div id="mgs-pane-code" style="display:none;">
        <div class="mgs-field">
          <label>CSS Global Livre (vale para todo o site — cores, fontes, animações, layout)</label>
          <textarea class="mgs-textarea" id="mgs-global-css" style="min-height:110px;" placeholder="/* Ex: body { font-family: 'Trebuchet MS', sans-serif; } */"></textarea>
        </div>
        <div class="mgs-field">
          <label>JavaScript Global Livre (scripts, efeitos, alertas, automações)</label>
          <textarea class="mgs-textarea" id="mgs-global-js" style="min-height:110px;" placeholder="// Ex: console.log('Modo Criador ativo!');"></textarea>
        </div>
        <button type="button" class="mgs-btn green" id="mgs-save-code">💾 Salvar CSS e JS Global</button>
      </div>

      <div id="mgs-pane-manage" style="display:none;">
        <p style="font-size:12px;color:#bbb;margin-top:0;">Gerencie alterações desta página (${PAGE_KEY}) ou limpe tudo.</p>
        <div id="mgs-list-patches" style="margin-bottom:12px;"></div>
        <div class="mgs-row">
          <button type="button" class="mgs-btn danger" id="mgs-clear-page">🗑️ Limpar Página Atual</button>
          <button type="button" class="mgs-btn danger" id="mgs-clear-all">💥 Resetar Todo o Site</button>
        </div>
      </div>
      <div id="mgs-pane-logs" style="display:none;">
        <div class="mgs-row"><button type="button" class="mgs-btn" id="mgs-logs-refresh">🔄 Atualizar</button></div>
        <div id="mgs-logs-box" class="mgs-ai-log" style="max-height:260px;display:block;"></div>
      </div>
      <div id="mgs-pane-alerts" style="display:none;">
        <div class="mgs-row"><button type="button" class="mgs-btn" id="mgs-alerts-refresh">🔄 Verificar agora</button></div>
        <div id="mgs-alerts-box" class="mgs-ai-log" style="max-height:260px;display:block;"></div>
      </div>
    `;
    document.body.appendChild(drawer);

    const $ = (id) => document.getElementById(id);

    function appendAiMsg(who, text) {
      const box = $("mgs-ai-history");
      const div = document.createElement("div");
      div.className = `mgs-ai-msg ${who}`;
      div.innerHTML = `<strong>${who === "me" ? "Você" : "IA"}:</strong> ${text}`;
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }

    (function () {
      const b = $("mgs-safe-toggle");
      let on = false;
      try { on = localStorage.getItem("mgs_safe") === "1"; } catch (e) {}
      b.textContent = on ? "🛡️ Seguro: ON" : "🛡️ Seguro: OFF";
      b.addEventListener("click", () => {
        try { if (on) localStorage.removeItem("mgs_safe"); else localStorage.setItem("mgs_safe", "1"); } catch (e) {}
        location.reload();
      });
    })();

    function describeAction(a) {
      if (a.type === "patch") return "Editar " + (a.selector || "item") + (a.hidden ? " ⚠️ ESCONDER" : "");
      if (a.type === "add") return "Adicionar bloco novo";
      if (a.type === "css") return (/(^|[\s,{])\*|\[class\*=|\[style\*=/.test(String(a.css)) ? "⚠️ REGRA AMPLA (pode afetar outros itens) " : "") + "CSS: " + String(a.css).slice(0, 120);
      if (a.type === "js") return "JS: " + String(a.js).slice(0, 80);
      return "Ação: " + a.type;
    }

    function showActionPreview(actions) {
      const box = $("mgs-ai-history");
      const card = document.createElement("div");
      card.className = "mgs-ai-msg bot";
      const title = document.createElement("strong");
      title.textContent = "Prévia (" + actions.length + " mudança(s)):";
      card.appendChild(title);
      actions.forEach((a) => {
        const d = document.createElement("div");
        d.textContent = "• " + describeAction(a);
        card.appendChild(d);
      });
      const row = document.createElement("div");
      row.style.cssText = "display:flex;gap:6px;margin-top:8px;";
      const ok = document.createElement("button");
      ok.type = "button"; ok.className = "mgs-btn primary"; ok.textContent = "✅ Aplicar";
      const no = document.createElement("button");
      no.type = "button"; no.className = "mgs-btn"; no.textContent = "✖ Cancelar";
      ok.addEventListener("click", async () => {
        row.remove();
        runStudioActions(actions);
        await persistState("Alterações aplicadas!");
        appendAiMsg("bot", "Aplicado. Se não gostou, toque em ↩️ Desfazer.");
      });
      no.addEventListener("click", () => {
        row.remove();
        appendAiMsg("bot", "Cancelado, nada foi alterado.");
      });
      const live = document.createElement("button");
      live.type = "button"; live.className = "mgs-btn"; live.textContent = "👁️ Ver ao vivo";
      let liveTimer = null;
      const stopLive = () => {
        const old = document.getElementById("mgs-preview-css");
        if (old) old.remove();
        if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
        live.textContent = "👁️ Ver ao vivo";
      };
      live.addEventListener("click", () => {
        if (document.getElementById("mgs-preview-css")) return stopLive();
        let css = "";
        actions.forEach((a) => {
          if (a.type === "css" && a.css) css += a.css + "\n";
          if (a.type === "patch" && a.selector && a.styles) {
            css += a.selector + "{" + Object.entries(a.styles).map(([k, v]) => k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase()) + ":" + v + " !important").join(";") + "}\n";
          }
        });
        if (!css.trim()) return appendAiMsg("bot", "Essa mudança não tem prévia ao vivo (só funciona pra CSS e estilos).");
        css += "\n#mg-studio-fab{display:flex !important;opacity:1 !important;visibility:visible !important;pointer-events:auto !important}";
        const st = document.createElement("style");
        st.id = "mgs-preview-css";
        st.textContent = css;
        document.head.appendChild(st);
        live.textContent = "⏹ Parar prévia";
        setDrawerOpen(false, true);
        liveTimer = setTimeout(stopLive, 25000);
      });
      ok.addEventListener("click", stopLive);
      no.addEventListener("click", stopLive);
      row.appendChild(ok);
      row.appendChild(live);
      row.appendChild(no);
      card.appendChild(row);
      box.appendChild(card);
      box.scrollTop = box.scrollHeight;
    }

    $("mgs-undo").addEventListener("click", async () => {
      if (!confirm("Desfazer a última mudança?")) return;
      try {
        const res = await fetch("/api/studio/rollback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: "{}"
        });
        const d = await res.json();
        if (!res.ok) return appendAiMsg("bot", d.error || "Não deu pra desfazer.");
        location.reload();
      } catch (e) {
        appendAiMsg("bot", "Falha ao desfazer.");
      }
    });

    function colorFamily(rgb) {
      const m = String(rgb).match(/[\d.]+/g);
      if (!m || m.length < 3) return null;
      const r = Number(m[0]), g = Number(m[1]), b = Number(m[2]);
      const al = m.length > 3 ? Number(m[3]) : 1;
      if (al < 0.2) return null;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 510;
      if (d < 25) return l > 0.85 ? "branco" : l < 0.15 ? "preto" : "cinza";
      let h;
      if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
      h = Math.round(h * 60); if (h < 0) h += 360;
      if (h < 15 || h >= 345) return "vermelho";
      if (h < 40) return "laranja";
      if (h < 70) return "amarelo";
      if (h < 165) return "verde";
      if (h < 200) return "ciano";
      if (h < 255) return "azul";
      if (h < 290) return "roxo";
      return "rosa";
    }

    function toHex(rgb) {
      const m = String(rgb).match(/[\d.]+/g) || [];
      return "#" + m.slice(0, 3).map((x) => Math.round(Number(x)).toString(16).padStart(2, "0")).join("");
    }

    function buildColorMap() {
      const out = {};
      let n = 0;
      for (const el of document.querySelectorAll("body *")) {
        if (++n > 1500) break;
        if (el.closest("#mg-studio-drawer") || el.id === "mg-studio-fab") continue;
        const cs = getComputedStyle(el);
        const cls = el.className && typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
        const sel = el.id && /^[\w-]+$/.test(el.id) ? "#" + el.id : el.tagName.toLowerCase() + (/^[\w-]+$/.test(cls) ? "." + cls : "");
        const props = [["background-color", "fundo"], ["color", "texto"], ["border-top-color", "borda"]];
        for (const [prop, lab] of props) {
          if (prop === "border-top-color" && parseFloat(cs.borderTopWidth) === 0) continue;
          const val = cs.getPropertyValue(prop);
          if (prop === "color" && el.parentElement && getComputedStyle(el.parentElement).color === val) continue;
          const fam = colorFamily(val);
          if (!fam || fam === "branco" || fam === "cinza") continue;
          const list = (out[fam] = out[fam] || []);
          const entry = sel + " " + lab + " " + toHex(val);
          if (list.length < 10 && list.indexOf(entry) === -1) list.push(entry);
        }
      }
      return out;
    }

    function buildSiteMap() {
      const vars = {};
      try {
        for (const sheet of document.styleSheets) {
          let rules;
          try { rules = sheet.cssRules; } catch (e) { continue; }
          for (const r of rules || []) {
            if (r.selectorText && /^(:root|html|body)$/.test(r.selectorText.trim())) {
              for (const n of r.style) {
                if (n.indexOf("--") === 0) vars[n] = r.style.getPropertyValue(n).trim().slice(0, 40);
              }
            }
          }
        }
      } catch (e) {}
      const seen = new Set();
      const items = [];
      document.querySelectorAll("[id], nav, header, footer, main, button, h1, h2, h3, [class]").forEach((el) => {
        if (items.length >= 45) return;
        if (el.closest("#mg-studio-drawer") || el.id === "mg-studio-fab") return;
        const cls = (el.className && typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "") || "";
        const sel = el.id && /^[\w-]+$/.test(el.id) ? "#" + el.id : el.tagName.toLowerCase() + (/^[\w-]+$/.test(cls) ? "." + cls : "");
        if (seen.has(sel)) return;
        seen.add(sel);
        const label = /^(H1|H2|H3|BUTTON)$/.test(el.tagName) ? (el.textContent || "").trim().slice(0, 20) : "";
        items.push(label ? sel + "=" + label : sel);
      });
      return { vars: Object.fromEntries(Object.entries(vars).slice(0, 40)), cores: buildColorMap(), items };
    }

    $("mgs-ai-send").addEventListener("click", async () => {
      const prompt = $("mgs-ai-input").value.trim();
      if (!prompt) return;
      appendAiMsg("me", prompt);
      $("mgs-ai-input").value = "";

      try {
        const res = await fetch("/api/studio/ai", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            prompt,
            context: { page: PAGE_KEY, selectedSelector, siteMap: buildSiteMap() }
          })
        });
        const data = await res.json();
        if (!res.ok) {
          appendAiMsg("bot", data.error || "Erro na IA.");
          return;
        }

        if (data.fallback || !Array.isArray(data.actions)) {
          appendAiMsg("bot", data.reply || "A IA não retornou ações seguras; nada foi resetado.");
        } else {
          appendAiMsg("bot", data.reply || "Feito!");
          if (data.actions.length > 0) showActionPreview(data.actions);
        }
      } catch (err) {
        appendAiMsg("bot", "Falha ao falar com a IA. Nenhuma alteração foi salva para evitar reset.");
      }
    });

    $("mgs-ai-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        $("mgs-ai-send").click();
      }
    });

    $("mgs-ai-mod").addEventListener("click", async () => {
      try {
        const res = await fetch("/api/studio/mod-summary", { credentials: "include" });
        const d = await res.json();
        if (!res.ok) return appendAiMsg("bot", d.error || "Sem acesso.");
        appendAiMsg(
          "bot",
          `Logs recentes: ${(d.logs || []).length} | Usuários com aviso/mute/ban: ${(d.mutedUsers || []).length} | IPs bloqueados: ${(d.blockedIps || []).length}.`
        );
      } catch {
        appendAiMsg("bot", "Não consegui ler os logs de moderação agora.");
      }
    });

    let lastDrawerToggleAt = 0;
    function setDrawerOpen(open, force = false) {
      const now = Date.now();
      const nextOpen = Boolean(open);
      if (!force && nextOpen !== panelOpen && now - lastDrawerToggleAt < 180) {
        return;
      }
      lastDrawerToggleAt = now;
      panelOpen = nextOpen;
      drawer.classList.toggle("open", nextOpen);
      if (nextOpen) {
        $("mgs-global-css").value = studioState.globalCss || "";
        $("mgs-global-js").value = studioState.globalJs || "";
        renderManageList();
      }
    }

    fab.addEventListener("click", () => setDrawerOpen(!panelOpen));
    $("mgs-close").addEventListener("click", () => {
      setInspect(false);
      setDrawerOpen(false);
    });

    let ownerLogsCache = null, ownerLogsAt = 0;
    async function fetchOwnerLogs() {
      if (ownerLogsCache && Date.now() - ownerLogsAt < 20000) return ownerLogsCache;
      const res = await fetch("/api/owner/logs", { credentials: "include" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Sem acesso aos logs (só o dono).");
      ownerLogsCache = d;
      ownerLogsAt = Date.now();
      return d;
    }
    const tmOf = (v) => { const n = Number(v); return (isNaN(n) ? new Date(v) : new Date(n)).getTime(); };
    const fmtAt = (v) => { const t = tmOf(v); return isNaN(t) ? String(v || "") : new Date(t).toLocaleString("pt-BR"); };
    function mkCell(tr, txt) {
      const td = document.createElement("td");
      td.textContent = String(txt == null ? "" : txt);
      td.style.cssText = "padding:5px 6px;border-bottom:1px solid #2f2d57;font-size:11px;vertical-align:top;";
      tr.appendChild(td);
    }
    async function loadLogs() {
      const box = $("mgs-logs-box");
      box.textContent = "Carregando...";
      try {
        const d = await fetchOwnerLogs();
        const visits = Array.isArray(d.visits) ? d.visits : [];
        const table = document.createElement("table");
        table.style.cssText = "border-collapse:collapse;width:100%;color:#e9e5ff;";
        const head = document.createElement("tr");
        ["Quando", "IP", "Aparelho", "Sistema", "Navegador", "Página"].forEach((h) => {
          const th = document.createElement("th");
          th.textContent = h;
          th.style.cssText = "text-align:left;padding:5px 6px;font-size:11px;color:#67e8f9;border-bottom:1px solid #3b3868;";
          head.appendChild(th);
        });
        table.appendChild(head);
        visits.slice(0, 60).forEach((v) => {
          const tr = document.createElement("tr");
          [fmtAt(v.at), v.ip, v.device, v.os, v.browser, v.path].forEach((x) => mkCell(tr, x));
          table.appendChild(tr);
        });
        const wrap = document.createElement("div");
        wrap.style.cssText = "overflow-x:auto;";
        wrap.appendChild(table);
        const info = document.createElement("div");
        info.style.cssText = "font-size:12px;color:#a1a1aa;margin-bottom:6px;";
        info.textContent = visits.length + " acessos recentes (mostrando até 60). Só você vê isso.";
        box.textContent = "";
        box.appendChild(info);
        box.appendChild(wrap);
      } catch (e) {
        box.textContent = e.message;
      }
    }
    async function loadAlerts() {
      const box = $("mgs-alerts-box");
      box.textContent = "Analisando...";
      try {
        const d = await fetchOwnerLogs();
        const visits = Array.isArray(d.visits) ? d.visits : [];
        const now = Date.now();
        const alerts = [];
        const byIp = {};
        visits.forEach((v) => {
          const t = tmOf(v.at);
          if (!isNaN(t) && now - t < 600000) byIp[v.ip] = (byIp[v.ip] || 0) + 1;
        });
        Object.keys(byIp).forEach((ip) => {
          if (byIp[ip] >= 30) alerts.push(["🔴", "IP " + ip + " fez " + byIp[ip] + " acessos nos últimos 10 min (possível robô)."]);
        });
        const adminIps = new Set(visits.filter((v) => /admin|logs|owner/i.test(String(v.path || ""))).map((v) => v.ip));
        if (adminIps.size > 1) alerts.push(["🟠", adminIps.size + " IPs diferentes abriram páginas de admin/logs. Confere se foram todos você."]);
        if (!alerts.length) alerts.push(["🟢", "Nada suspeito nos acessos recentes."]);
        box.textContent = "";
        alerts.forEach((a) => {
          const div = document.createElement("div");
          div.className = "mgs-ai-msg bot";
          div.style.maxWidth = "100%";
          div.textContent = a[0] + " " + a[1];
          box.appendChild(div);
        });
      } catch (e) {
        box.textContent = e.message;
      }
    }
    $("mgs-logs-refresh").addEventListener("click", () => { ownerLogsCache = null; loadLogs(); });
    $("mgs-alerts-refresh").addEventListener("click", () => { ownerLogsCache = null; loadAlerts(); });

    drawer.querySelectorAll(".mgs-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        drawer.querySelectorAll(".mgs-tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const target = btn.dataset.tab;
        ["ai", "edit", "add", "code", "manage", "logs", "alerts"].forEach((t) => {
          $(`mgs-pane-${t}`).style.display = t === target ? "block" : "none";
        });
        if (target === "manage") renderManageList();
        if (target === "logs") loadLogs();
        if (target === "alerts") loadAlerts();
      });
    });

    let lastHover = null;
    function setInspect(on) {
      inspectMode = on;
      $("mgs-toggle-inspect").textContent = on ? "🛑 Parar Seleção" : "🎯 Tocar no Site";
      $("mgs-toggle-inspect").classList.toggle("primary", on);
      if (!on && lastHover) {
        lastHover.classList.remove("mg-studio-hover-outline");
        lastHover = null;
      }
    }

    $("mgs-toggle-inspect").addEventListener("click", () => {
      const next = !inspectMode;
      setInspect(next);
      if (next) {
        setDrawerOpen(false);
        showToast("Toque em qualquer elemento da página para editar!");
      }
    });

    function selectElement(el) {
      if (!el || el.closest("#mg-studio-drawer") || el.closest("#mg-studio-fab")) return;
      if (selectedEl) selectedEl.classList.remove("mg-studio-selected-outline");
      selectedEl = el;
      selectedSelector = getUniqueSelector(el);
      selectedEl.classList.add("mg-studio-selected-outline");

      $("mgs-sel-label").textContent = selectedSelector;
      $("mgs-edit-html").value = el.innerHTML.trim();
      const cs = getComputedStyle(el);
      $("mgs-font-size").value = parseInt(cs.fontSize, 10) || "";
      $("mgs-icon-url").value = "";
      setInspect(false);
      setDrawerOpen(true);
    }

    document.addEventListener("mouseover", (e) => {
      if (!inspectMode) return;
      const t = e.target;
      if (t.closest("#mg-studio-drawer") || t.closest("#mg-studio-fab")) return;
      if (lastHover && lastHover !== t) lastHover.classList.remove("mg-studio-hover-outline");
      lastHover = t;
      t.classList.add("mg-studio-hover-outline");
    }, true);

    document.addEventListener("click", (e) => {
      if (!inspectMode) return;
      const t = e.target;
      if (t.closest("#mg-studio-drawer") || t.closest("#mg-studio-fab")) return;
      e.preventDefault();
      e.stopPropagation();
      selectElement(t);
    }, true);

    async function uploadFile(file) {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/studio/upload", {
        method: "POST",
        credentials: "include",
        body: fd
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Falha no upload");
      return data.url;
    }

    $("mgs-upload-icon").addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        showToast("Enviando imagem da galeria...");
        const url = await uploadFile(f);
        $("mgs-icon-url").value = url;
        showToast("Imagem carregada! Clique em Salvar Alteração.");
      } catch (err) {
        alert(err.message);
      }
    });

    $("mgs-apply-edit").addEventListener("click", async () => {
      if (!selectedSelector) {
        alert("Toque em '🎯 Tocar no Site' e selecione um item primeiro.");
        return;
      }
      const bucket = ensurePageBucket(PAGE_KEY);
      const prev = bucket.patches[selectedSelector] || {};
      const styles = { ...(prev.styles || {}) };

      const ff = $("mgs-font-family").value;
      const fs = $("mgs-font-size").value;
      const col = $("mgs-color").value;
      const bg = $("mgs-bg").value.trim();
      const rad = $("mgs-radius").value;
      const w = $("mgs-width").value.trim();
      const h = $("mgs-height").value.trim();

      if (ff) styles.fontFamily = ff;
      if (fs) styles.fontSize = `${fs}px`;
      if (col) styles.color = col;
      if (bg) styles.background = bg;
      if (rad !== "") styles.borderRadius = `${rad}px`;
      if (w) styles.width = w;
      if (h) styles.height = h;

      const iconUrl = $("mgs-icon-url").value.trim();
      const htmlVal = $("mgs-edit-html").value;

      bucket.patches[selectedSelector] = {
        ...prev,
        html: htmlVal,
        iconUrl: iconUrl || prev.iconUrl || "",
        styles,
        hidden: false
      };

      await persistState("Alteração salva e publicada!");
    });

    $("mgs-hide-el").addEventListener("click", async () => {
      if (!selectedSelector) return alert("Selecione um item primeiro.");
      const bucket = ensurePageBucket(PAGE_KEY);
      bucket.patches[selectedSelector] = {
        ...(bucket.patches[selectedSelector] || {}),
        hidden: true
      };
      await persistState("Item ocultado!");
    });

    $("mgs-reset-el").addEventListener("click", async () => {
      if (!selectedSelector) return alert("Selecione um item primeiro.");
      const bucket = ensurePageBucket(PAGE_KEY);
      delete bucket.patches[selectedSelector];
      await persistState("Item restaurado! Recarregando...");
      location.reload();
    });

    $("mgs-btn-insert").addEventListener("click", async () => {
      const type = $("mgs-add-type").value;
      const pos = $("mgs-add-pos").value;
      const title = $("mgs-add-title").value.trim();
      const link = $("mgs-add-link").value.trim();
      const rawHtml = $("mgs-add-raw-html").value.trim();
      const fileInput = $("mgs-add-file");

      let uploadedUrl = "";
      if (fileInput.files && fileInput.files[0]) {
        try {
          uploadedUrl = await uploadFile(fileInput.files[0]);
        } catch (err) {
          return alert(err.message);
        }
      }

      const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));
      const okLink = (u) => (/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(u) ? u : "");
      const blockTpl = (kind, t, u) => {
        const l = okLink(u);
        if (kind === "promo") {
          return `<div style="margin:12px;padding:16px;border-radius:16px;background:linear-gradient(135deg,#ff5500,#ff9900);color:#fff;text-align:center;font-family:system-ui,sans-serif;"><div style="font-size:12px;font-weight:800;letter-spacing:1px;opacity:.9;">🔥 PROMOÇÃO</div><div style="font-size:20px;font-weight:900;margin:4px 0;">${esc(t || "Oferta especial")}</div>${l ? `<a href="${esc(l)}" style="display:inline-block;margin-top:8px;padding:9px 16px;background:#fff;color:#ff5500;font-weight:800;border-radius:10px;text-decoration:none;">Ver agora →</a>` : ""}</div>`;
        }
        if (kind === "whatsapp") {
          const n = String(u).replace(/\D/g, "");
          const wa = /^https?:\/\//i.test(u) ? u : (n ? "https://wa.me/" + n : "#");
          return `<div style="margin:12px 0;text-align:center;"><a href="${esc(wa)}" style="display:inline-flex;align-items:center;gap:8px;padding:12px 18px;background:#25d366;color:#fff;font-weight:800;border-radius:12px;text-decoration:none;font-family:system-ui,sans-serif;">💬 ${esc(t || "Chamar no WhatsApp")}</a></div>`;
        }
        if (kind === "aviso") {
          return `<div style="margin:10px 12px;padding:11px 14px;border-radius:12px;background:#3b2a00;border:1px solid #fbbf24;color:#fde68a;font-family:system-ui,sans-serif;font-size:14px;">⚠️ ${esc(t || "Aviso importante")}${l ? ` <a href="${esc(l)}" style="color:#fbbf24;font-weight:800;">Saiba mais</a>` : ""}</div>`;
        }
        if (kind === "rodape") {
          return `<div style="margin:18px 0 8px;padding:14px;text-align:center;color:#9ca3af;font-size:12px;font-family:system-ui,sans-serif;border-top:1px solid #2d3040;">${esc(t || "© lojinha FF")}${l ? ` · <a href="${esc(l)}" style="color:#9ca3af;">Contato</a>` : ""}</div>`;
        }
        return "";
      };
      let html = rawHtml || blockTpl(type, title, link);
      if (!html) {
        if (type === "image" && uploadedUrl) {
          html = `<div style="margin:12px 0;text-align:center;">${link ? `<a href="${link}">` : ""}<img src="${uploadedUrl}" style="max-width:100%;border-radius:12px;">${link ? `</a>` : ""}</div>`;
        } else if (type === "button") {
          html = `<div style="margin:12px 0;text-align:center;"><a href="${link || "#"}" style="display:inline-flex;align-items:center;gap:8px;padding:12px 18px;background:#ff5500;color:#fff;font-weight:800;border-radius:12px;text-decoration:none;">${uploadedUrl ? `<img src="${uploadedUrl}" style="width:20px;height:20px;">` : ""}${title || "Novo Botão"}</a></div>`;
        } else {
          html = `<div style="margin:12px;padding:14px;background:#1d1f27;border:1px solid #ff6a00;border-radius:14px;color:#fff;display:flex;align-items:center;gap:12px;">${uploadedUrl ? `<img src="${uploadedUrl}" style="width:42px;height:42px;border-radius:8px;object-fit:cover;">` : ""}<div><strong>${title || "Novo Bloco"}</strong>${link ? `<div><a href="${link}" style="color:#ff9900;font-size:13px;">Acessar →</a></div>` : ""}</div></div>`;
        }
      }

      const bucket = ensurePageBucket(PAGE_KEY);
      bucket.additions.push({
        id: "blk_" + Date.now(),
        position: pos,
        anchorSelector: selectedSelector || "",
        html
      });

      fileInput.value = "";
      $("mgs-add-title").value = "";
      $("mgs-add-raw-html").value = "";
      await persistState("Novo elemento adicionado ao site!");
    });

    $("mgs-save-code").addEventListener("click", async () => {
      studioState.globalCss = $("mgs-global-css").value;
      studioState.globalJs = $("mgs-global-js").value;
      window.__MG_STUDIO_JS_RAN__ = false;
      await persistState("CSS e JS global salvos!");
    });

    function renderManageList() {
      const box = $("mgs-list-patches");
      const bucket = ensurePageBucket(PAGE_KEY);
      const keys = Object.keys(bucket.patches);
      const adds = bucket.additions;
      box.innerHTML = `<div style="font-size:12px;color:#aaa;">Itens editados: <strong>${keys.length}</strong> | Blocos adicionados: <strong>${adds.length}</strong></div>`;
    }

    $("mgs-clear-page").addEventListener("click", async () => {
      if (!confirm("Remover todas as edições visuais desta página?")) return;
      studioState.pages[PAGE_KEY] = { patches: {}, additions: [] };
      await persistState("Página resetada!");
      location.reload();
    });

    $("mgs-clear-all").addEventListener("click", async () => {
      if (!confirm("Tem certeza que deseja resetar TODO o site ao original?")) return;
      studioState = { pages: {}, globalCss: "", globalJs: "" };
      await persistState("Site resetado!");
      location.reload();
    });
  }

  function isSafeMode() {
    try {
      if (location.search.indexOf("safe=1") !== -1) return true;
      if (localStorage.getItem("mgs_safe") === "1") return true;
      const now = Date.now();
      const t = JSON.parse(sessionStorage.getItem("mgs_loads") || "[]").filter((x) => now - x < 8000);
      t.push(now);
      sessionStorage.setItem("mgs_loads", JSON.stringify(t));
      if (t.length >= 4) { localStorage.setItem("mgs_safe", "1"); return true; }
    } catch (e) {}
    return false;
  }

  async function init() {
    try {
      const res = await fetch("/api/studio/state", { credentials: "include" });
      const data = await res.json();
      if (data && data.state) {
        studioState = data.state;
        if (location.search.indexOf("safe=1") === -1) applyAllCustomizations();
      }
      if (data && data.canEdit) {
        canEdit = true;
        buildCreatorUI();
      }
    } catch (err) {
      console.error("[Studio Init]", err);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
