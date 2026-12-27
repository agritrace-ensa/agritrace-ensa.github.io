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
    NotRegistered: "Ce compte n'est pas (ou plus) un acteur enregistré.",
    AlreadyRecalled: "Ce lot a déjà été rappelé.",
    AlreadyRegistered: "Ce compte est déjà un acteur enregistré.",
    NoPendingRequest: "Aucune demande d'inscription en attente pour ce compte.",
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

  /** Lit un objet JSON dans un champ « détails » (null si ce n'est pas du JSON) */
  function parseJson(details) {
    try {
      const o = JSON.parse(details);
      return o && typeof o === "object" ? o : null;
    } catch (_) { return null; }
  }

  /**
   * Chaîne du froid : un acteur déclare une limite dans les détails d'un
   * événement ({"tempMaxC":4} et/ou {"tempMinC":0}), puis les relevés suivants
   * du même lot ({"tempC":…} ou {"tempC_min":…,"tempC_max":…}) sont comparés.
   * Renvoie [{ index, message }] pour chaque relevé hors limite.
   * Les relevés restent on-chain tels quels : l'alerte est calculée à la lecture.
   */
  function coldChainIssues(history) {
    const num = (v) => (v === undefined || v === null || v === "" || isNaN(Number(v)) ? null : Number(v));
    let max = null, min = null;
    const issues = [];
    history.forEach((ev, index) => {
      const d = parseJson(ev.details);
      if (!d) return;
      if (num(d.tempMaxC) !== null) max = num(d.tempMaxC);
      if (num(d.tempMinC) !== null) min = num(d.tempMinC);
      const readings = [num(d.tempC), num(d.tempC_min), num(d.tempC_max)].filter((v) => v !== null);
      if (!readings.length) return;
      const hi = Math.max(...readings), lo = Math.min(...readings);
      if (max !== null && hi > max) issues.push({ index, message: `Température relevée ${hi} °C > limite ${max} °C` });
      else if (min !== null && lo < min) issues.push({ index, message: `Température relevée ${lo} °C < limite ${min} °C` });
    });
    return issues;
  }

  /** Une inspection est non conforme si le contrat a préfixé ses détails par [NON CONFORME] */
  const isFailedInspection = (ev) => Number(ev.eventType) === 9 && String(ev.details).startsWith("[NON CONFORME]");

  /** Nom, localisation et rôle d'une liste d'adresses (avec cache) */
  const nameCache = {};
  async function loadNames(addresses) {
    await Promise.all([...new Set(addresses)].filter((a) => !nameCache[a]).map(async (a) => {
      const [p, role] = await Promise.all([
        readContract.methods.participants(a).call(),
        readContract.methods.roleOf(a).call(),
      ]);
      nameCache[a] = { name: p.name || short(a), location: p.location, role, registered: p.registered };
    }));
    return nameCache;
  }

  /** Tous les lots du contrat (par tranches de 100) */
  async function loadAllBatches() {
    const count = Number(await readContract.methods.batchCount().call());
    const out = [];
    for (let from = 1; from <= count; from += 100) {
      out.push(...await readContract.methods.getBatches(from, Math.min(from + 99, count)).call());
    }
    return out;
  }

  /** Hash keccak256 d'un fichier (même algorithme que celui ancré on-chain) */
  async function hashFile(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    return readWeb3.utils.keccak256(buf);
  }

  /** Charge un lot, son historique, ses détenteurs et sa généalogie complète (parents) */
  async function loadTrace(batchId) {
    const lineage = (await readContract.methods.getLineage(batchId).call()).map(Number);
    const m = readContract.methods;
    const [batches, histories, custodians] = await Promise.all([
      Promise.all(lineage.map((id) => m.getBatch(id).call())),
      Promise.all(lineage.map((id) => m.getHistory(id).call())),
      Promise.all(lineage.map((id) => m.getCustodians(id).call())),
    ]);
    const names = await loadNames([...histories.flat().map((ev) => ev.actor), ...custodians.flat()]);
    return { lineage, batches, histories, custodians, names };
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
    hashFile, loadTrace, verifyUrl, qrCanvas, parseJson, coldChainIssues, isFailedInspection,
    loadNames, loadAllBatches,
  };
})();
