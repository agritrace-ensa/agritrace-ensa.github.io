/* Fonctions partagées entre l'espace acteurs (index.html) et la page consommateur (verify.html) */
(function () {
  const CFG = window.APP_CONFIG;
  if (!CFG) {
    document.body.innerHTML =
      '<p style="padding:2rem;font-family:sans-serif">config.js introuvable : lance <code>npm run deploy:local</code> avant d\'ouvrir la DApp.</p>';
    throw new Error("APP_CONFIG missing");
  }

  const EVENT_TYPES = [
    { key: "Harvest",      label: "Récolte",              icon: "🌱" },
    { key: "Processing",   label: "Transformation",       icon: "🏭" },
    { key: "QualityCheck", label: "Contrôle qualité",     icon: "🔬" },
    { key: "Storage",      label: "Stockage",             icon: "📦" },
    { key: "Transfer",     label: "Transfert de garde",   icon: "🤝" },
    { key: "Shipment",     label: "Transport",            icon: "🚚" },
    { key: "Reception",    label: "Réception",            icon: "📥" },
    { key: "OnSale",       label: "Mise en rayon",        icon: "🏪" },
    { key: "Sold",         label: "Vendu",                icon: "🧾" },
    { key: "Inspection",   label: "Inspection officielle",icon: "🛡️" },
    { key: "Recall",       label: "RAPPEL SANITAIRE",     icon: "⛔" },
  ];
  const STATUS = [
    { label: "Actif", cls: "ok" },
    { label: "Rappelé", cls: "danger" },
    { label: "Vendu / consommé", cls: "muted" },
  ];
  const ROLE_LABELS = {
    ADMIN: "Administrateur", FARMER: "Agriculteur", PROCESSOR: "Transformateur",
    DISTRIBUTOR: "Distributeur", RETAILER: "Détaillant", INSPECTOR: "Inspecteur", NONE: "Aucun rôle",
  };
  const ERROR_MESSAGES = {
    AccessControlUnauthorizedAccount: "Ton compte n'a pas le rôle requis pour cette action.",
    BatchNotFound: "Ce lot n'existe pas.",
    NotCurrentHolder: "Tu n'es pas le détenteur actuel de ce lot.",
    BatchNotActive: "Ce lot n'est plus actif (rappelé ou déjà vendu).",
    InvalidRecipient: "Destinataire invalide : il doit être un acteur situé en aval dans la chaîne.",
    InvalidEventType: "Type d'événement non autorisé pour ce rôle.",
  };

  const readWeb3 = new Web3(CFG.rpcUrl); // lecture seule, sans portefeuille
  const readContract = new readWeb3.eth.Contract(CFG.abi, CFG.contractAddress);

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "");
  const fmtDate = (ts) => new Date(Number(ts) * 1000).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
  const ZERO_HASH = "0x" + "0".repeat(64);

  function errorMessage(e) {
    const name = e?.cause?.errorName || e?.innerError?.errorName;
    if (name && ERROR_MESSAGES[name]) return ERROR_MESSAGES[name];
    if (e?.code === 4001 || /User denied|rejected/i.test(e?.message || "")) return "Transaction refusée dans MetaMask.";
    return e?.cause?.message || e?.message || String(e);
  }

  /** Détails : si c'est du JSON, on l'affiche sous forme de puces clé/valeur */
  function renderDetails(details) {
    try {
      const obj = JSON.parse(details);
      if (obj && typeof obj === "object") {
        return '<div class="kv">' + Object.entries(obj).map(([k, v]) => `<span><b>${esc(k)}</b> ${esc(v)}</span>`).join("") + "</div>";
      }
    } catch (_) {}
    return `<p>${esc(details)}</p>`;
  }

  /** Hash keccak256 d'un fichier (même algorithme que celui ancré on-chain) */
  async function hashFile(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    return readWeb3.utils.keccak256(buf);
  }

  /** Charge un lot, son historique et sa généalogie complète (parents) */
  async function loadTrace(batchId) {
    const lineage = (await readContract.methods.getLineage(batchId).call()).map(Number);
    const batches = await Promise.all(lineage.map((id) => readContract.methods.getBatch(id).call()));
    const histories = await Promise.all(lineage.map((id) => readContract.methods.getHistory(id).call()));
    const actors = new Set();
    histories.flat().forEach((ev) => actors.add(ev.actor));
    const names = {};
    await Promise.all([...actors].map(async (a) => {
      const p = await readContract.methods.participants(a).call();
      const role = await readContract.methods.roleOf(a).call();
      names[a] = { name: p.name || short(a), location: p.location, role };
    }));
    return { lineage, batches, histories, names };
  }

  function verifyUrl(batchId) {
    let base;
    try { base = localStorage.getItem("qrBaseUrl"); } catch (_) {}
    if (!base) base = CFG.publicBaseUrl || location.href.replace(/[^/]*(\?.*)?$/, "");
    if (!base.endsWith("/")) base += "/";
    return `${base}verify.html?batch=${batchId}`;
  }

  /** Génère un QR code (canvas) pour un lot */
  function qrCanvas(text, size = 260) {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount(), margin = 4, cell = Math.floor(size / (n + margin * 2));
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = cell * (n + margin * 2);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#111";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
      if (qr.isDark(r, c)) ctx.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
    return canvas;
  }

  window.Agri = {
    CFG, EVENT_TYPES, STATUS, ROLE_LABELS, ZERO_HASH,
    readWeb3, readContract, esc, short, fmtDate, errorMessage, renderDetails,
    hashFile, loadTrace, verifyUrl, qrCanvas,
  };
})();
