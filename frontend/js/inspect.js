/* Page inspecteur : tableau de bord de tous les lots + enquête de contamination (lecture seule) */
(function () {
  const A = window.Agri;
  const $ = (id) => document.getElementById(id);
  const m = A.readContract.methods;

  // Données chargées une fois : rows[i] = { b, history, flags }
  let rows = [];
  let names = {};
  let filter = "all";

  const FILTERS = [
    { key: "all",      label: "Tous les lots",           cls: "",       test: () => true },
    { key: "active",   label: "En circulation",          cls: "",       test: (r) => Number(r.b.status) === 0 },
    { key: "recalled", label: "Rappelés",                cls: "danger", test: (r) => Number(r.b.status) === 1 },
    { key: "sold",     label: "Vendus / consommés",      cls: "",       test: (r) => Number(r.b.status) === 2 },
    { key: "failed",   label: "Inspection non conforme", cls: "danger", test: (r) => r.flags.failed },
    { key: "cold",     label: "Froid non respecté",      cls: "warn",   test: (r) => r.flags.cold > 0 },
  ];

  function flagsOf(history) {
    return {
      failed: history.some(A.isFailedInspection),
      cold: A.coldChainIssues(history).length,
      inspected: history.some((e) => Number(e.eventType) === 9),
    };
  }

  const statusPill = (b) => { const s = A.STATUS[Number(b.status)]; return `<span class="pill ${s.cls}">${s.label}</span>`; };
  const flagPills = (f) => [
    f.failed ? '<span class="pill danger">Inspection NC</span>' : "",
    f.cold ? `<span class="pill" style="background:#fff3d6;color:#8a5a10">🌡️ Froid ×${f.cold}</span>` : "",
    !f.failed && f.inspected ? '<span class="pill ok">Inspecté</span>' : "",
  ].join("");
  const nameOf = (a) => A.esc(names[a]?.name || A.short(a));

  // ------------------------------------------------------------ Tableau de bord
  async function loadDashboard() {
    $("table").textContent = "Lecture de la blockchain…";
    const batches = await A.loadAllBatches();
    const histories = await Promise.all(batches.map((b) => m.getHistory(b.id).call()));
    names = await A.loadNames(batches.map((b) => b.currentHolder));
    rows = batches.map((b, i) => ({ b, history: histories[i], flags: flagsOf(histories[i]) }));
    renderDashboard();
  }

  function renderDashboard() {
    $("stats").innerHTML = FILTERS.map((f) => `
      <div class="stat ${f.cls} ${filter === f.key ? "active" : ""}" data-filter="${f.key}">
        <b>${rows.filter(f.test).length}</b><small>${f.label}</small></div>`).join("");

    const q = $("filterText").value.trim().toLowerCase();
    const test = FILTERS.find((f) => f.key === filter).test;
    const shown = rows.filter(test).filter((r) => !q ||
      [r.b.productName, r.b.origin, names[r.b.currentHolder]?.name].join(" ").toLowerCase().includes(q));

    $("table").innerHTML = shown.length ? `
      <table><thead><tr><th>Lot</th><th>Produit</th><th>Origine</th><th>Détenteur</th><th>Statut</th><th>Alertes</th><th></th></tr></thead><tbody>
      ${shown.slice().reverse().map(({ b, flags }) => `
        <tr><td>#${b.id}${Number(b.parentBatchId) ? ` <small style="color:var(--muted)">← #${b.parentBatchId}</small>` : ""}</td>
          <td>${A.esc(b.productName)}</td><td>${A.esc(b.origin)}</td><td>${nameOf(b.currentHolder)}</td>
          <td>${statusPill(b)}</td><td><div class="flags">${flagPills(flags)}</div></td>
          <td style="white-space:nowrap"><a class="btn secondary small" href="verify.html?batch=${b.id}" target="_blank">Voir</a>
            <button class="btn small" data-case="${b.id}">Enquêter</button></td></tr>`).join("")}
      </tbody></table>` : '<p style="color:var(--muted)">Aucun lot ne correspond.</p>';
  }

  // ------------------------------------------------------------ Enquête
  async function investigate(id) {
    id = Number(id);
    if (!id) return;
    $("caseInput").value = id;
    history.replaceState(null, "", `?batch=${id}`);
    const out = $("caseResult");
    out.innerHTML = "<p>Enquête en cours…</p>";
    try {
      const lineage = (await m.getLineage(id).call()).map(Number);
      const source = lineage[lineage.length - 1];
      const tree = [source, ...(await m.getDescendants(source).call()).map(Number)];
      const [batches, histories, custodians] = await Promise.all([
        Promise.all(tree.map((x) => m.getBatch(x).call())),
        Promise.all(tree.map((x) => m.getHistory(x).call())),
        Promise.all(tree.map((x) => m.getCustodians(x).call())),
      ]);
      Object.assign(names, await A.loadNames(custodians.flat()));
      const node = {};
      tree.forEach((x, i) => (node[x] = { b: batches[i], history: histories[i], custodians: custodians[i], flags: flagsOf(histories[i]), kids: [] }));
      tree.slice(1).forEach((x) => node[Number(node[x].b.parentBatchId)].kids.push(x));
      out.innerHTML = renderCase(id, source, lineage, tree, node);
    } catch (e) {
      out.innerHTML = `<div class="banner danger">❌ ${A.esc(A.errorMessage(e))}</div>`;
    }
  }

  function renderCase(suspect, source, lineage, tree, node) {
    const renderNode = (x) => {
      const n = node[x];
      const cls = x === suspect ? "suspect" : x === source && source !== suspect ? "source" : "";
      const tag = x === suspect ? "🎯 lot signalé" : x === source ? "🧪 source commune" : "";
      const path = n.custodians.map((a) => nameOf(a)).join(" → ");
      return `<li><div class="node ${cls}">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <b>#${x} ${A.esc(n.b.productName)}</b> ${statusPill(n.b)} ${flagPills(n.flags)}
            ${tag ? `<small style="color:var(--muted)">${tag}</small>` : ""}
            <a href="verify.html?batch=${x}" target="_blank" style="margin-left:auto;font-size:.85rem">historique ↗</a>
          </div>
          <div class="path">📦 ${n.b.quantity} ${A.esc(n.b.unit)} · Détenteurs : ${path}</div>
        </div>
        ${n.kids.length ? `<ul class="tree">${n.kids.map(renderNode).join("")}</ul>` : ""}</li>`;
    };

    const products = tree.filter((x) => x !== source);
    const stillActive = tree.filter((x) => Number(node[x].b.status) === 0);
    const actors = new Map();
    tree.forEach((x) => node[x].custodians.forEach((a) => actors.set(a, names[a])));
    const places = new Set();
    tree.forEach((x) => node[x].history.forEach((e) => e.location && places.add(e.location)));
    const sourceRecalled = Number(node[source].b.status) === 1;

    const route = lineage.length > 1
      ? `Le lot signalé <b>#${suspect}</b> provient de ${lineage.slice(1).map((x) => `#${x} (${A.esc(node[x].b.productName)})`).join(" ← ")}.`
      : `Le lot signalé <b>#${suspect}</b> est lui-même une matière première.`;
    const action = sourceRecalled
      ? `<div class="banner ok">✅ La source #${source} est déjà rappelée : tous les lots de l'arbre sont bloqués.</div>`
      : `<div class="banner warn">➡️ Action recommandée : depuis l'<a href="index.html">espace acteurs</a> (compte Inspecteur),
          rappeler le lot source <b>#${source}</b>. Le contrat bloque alors automatiquement les ${products.length} lot(s) qui en dérivent.
          ${stillActive.length ? `<br><small style="font-weight:400">${stillActive.length} lot(s) encore en circulation : ${stillActive.map((x) => "#" + x).join(", ")}.</small>` : ""}</div>`;

    return `
      <p>${route} Source commune : <b>#${source} ${A.esc(node[source].b.productName)}</b>
        (${A.esc(node[source].b.origin)}). Produits fabriqués à partir de cette source : <b>${products.length}</b>.</p>
      ${action}
      <ul class="tree root">${renderNode(source)}</ul>
      <div class="summary">
        <div class="card"><h2>👥 Acteurs à contacter (${actors.size})</h2><ul>
          ${[...actors].map(([a, n]) => `<li><b>${A.esc(n?.name || A.short(a))}</b> — ${A.ROLE_LABELS[n?.role] || "?"}${n?.location ? ", " + A.esc(n.location) : ""}</li>`).join("")}
        </ul></div>
        <div class="card"><h2>📍 Lieux traversés (${places.size})</h2><ul>
          ${[...places].map((p) => `<li>${A.esc(p)}</li>`).join("")}
        </ul></div>
      </div>`;
  }

  // ------------------------------------------------------------ Événements
  $("stats").addEventListener("click", (e) => {
    const s = e.target.closest("[data-filter]"); if (!s) return;
    filter = s.dataset.filter; renderDashboard();
  });
  $("filterText").addEventListener("input", renderDashboard);
  $("table").addEventListener("click", (e) => {
    const b = e.target.closest("[data-case]"); if (!b) return;
    investigate(b.dataset.case);
    $("investigation").scrollIntoView({ behavior: "smooth" });
  });
  $("caseBtn").onclick = () => investigate($("caseInput").value);
  $("caseInput").addEventListener("keydown", (e) => e.key === "Enter" && investigate(e.target.value));
  $("reloadBtn").onclick = () => loadDashboard().catch((e) => ($("table").textContent = A.errorMessage(e)));

  loadDashboard().catch((e) => ($("table").innerHTML = `<div class="banner danger">❌ ${A.esc(A.errorMessage(e))}</div>`));
  const initial = new URLSearchParams(location.search).get("batch");
  if (initial) investigate(initial);
})();
