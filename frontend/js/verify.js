/* Page consommateur / inspecteur : lecture seule, aucun portefeuille requis */
(function () {
  const A = window.Agri;
  const $ = (id) => document.getElementById(id);
  const result = $("result");
  let scanner = null;

  function toast(msg, kind = "") {
    const t = $("toast");
    t.textContent = msg; t.className = kind; clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.add("hidden"), 4500);
  }

  async function show(batchId) {
    batchId = Number(batchId);
    if (!batchId) return;
    $("batchInput").value = batchId;
    history.replaceState(null, "", `?batch=${batchId}`);
    result.innerHTML = '<div class="card">Lecture de la blockchain…</div>';
    try {
      const trace = await A.loadTrace(batchId);
      result.innerHTML = render(trace);
      bindDocChecks();
    } catch (e) {
      result.innerHTML = `<div class="banner danger">❌ ${A.esc(A.errorMessage(e))}</div>`;
    }
  }

  function render({ lineage, batches, histories, custodians, names }) {
    const b = batches[0];
    const status = Number(b.status);
    // Un lot est dangereux s'il est rappelé OU si un de ses lots parents l'est
    const recalled = batches.some((x) => Number(x.status) === 1);
    // Dernière inspection de CHAQUE lot de la généalogie : un contrôle conforme sur la
    // matière première ne doit pas masquer une non-conformité du produit (et inversement).
    const inspections = histories
      .map((h, i) => ({ id: lineage[i], ev: h.filter((e) => Number(e.eventType) === 9).pop() }))
      .filter((x) => x.ev);
    const failedInspections = inspections.filter((x) => A.isFailedInspection(x.ev));
    const ownInspection = inspections.find((x) => x.id === lineage[0]);
    // Alertes chaîne du froid, par lot de la généalogie : cold[i] = Map(index événement -> message)
    const cold = histories.map((h) => new Map(A.coldChainIssues(h).map((x) => [x.index, x.message])));
    const coldCount = cold.reduce((n, m) => n + m.size, 0);

    let banner;
    if (recalled) {
      const reason = histories.flat().find((e) => Number(e.eventType) === 10)?.details || "";
      banner = `<div class="banner danger">⛔ PRODUIT RAPPELÉ — NE PAS CONSOMMER<br><small style="font-weight:400">${A.esc(reason)}</small></div>`;
    } else if (failedInspections.length) {
      banner = failedInspections.map(({ id, ev }) => `<div class="banner warn">⚠️ Dernière inspection officielle du lot #${id} NON CONFORME (${A.fmtDate(ev.timestamp)})
        <br><small style="font-weight:400">${A.esc(ev.details.replace("[NON CONFORME] ", ""))} — enquête en cours, prudence.</small></div>`).join("");
    } else if (ownInspection) {
      banner = `<div class="banner ok">✅ Produit authentique et inspecté conforme le ${A.fmtDate(ownInspection.ev.timestamp)}</div>`;
    } else if (inspections.length) {
      // Seule la matière première a été contrôlée : ne pas laisser croire que le produit l'a été
      const list = inspections.map(({ id, ev }) =>
        `lot #${id} (${A.esc(batches[lineage.indexOf(id)].productName)}) inspecté conforme le ${A.fmtDate(ev.timestamp)}`).join(", ");
      banner = `<div class="banner ok">✅ Produit authentique — historique vérifié on-chain
        <br><small style="font-weight:400">Ce produit n'a pas été inspecté lui-même. Matière première : ${list}.</small></div>`;
    } else {
      banner = `<div class="banner ok">✅ Produit authentique — historique vérifié on-chain</div>`;
    }
    if (!recalled && coldCount) {
      banner += `<div class="banner warn">🌡️ Chaîne du froid non respectée : ${coldCount} relevé(s) hors limite dans l'historique ci-dessous.</div>`;
    }

    const holder = names[b.currentHolder]?.name || A.short(b.currentHolder);
    const product = `
      <div class="card product" style="margin-bottom:18px">
        <span class="pill ${A.STATUS[status].cls}">${A.STATUS[status].label}</span>
        <h2>${A.esc(b.productName)}</h2>
        <div class="meta" style="color:var(--muted)">Lot #${b.id} · Origine : ${A.esc(b.origin)}</div>
        <div class="facts">
          <div><b>Quantité</b>${b.quantity} ${A.esc(b.unit)}</div>
          <div><b>Créé le</b>${A.fmtDate(b.createdAt)}</div>
          <div><b>Détenteur actuel</b>${A.esc(holder)}</div>
          <div><b>Étapes enregistrées</b>${histories.reduce((n, h) => n + h.length, 0)}</div>
        </div>
      </div>`;

    // Timeline : du lot le plus ancien (matière première) au lot actuel
    let timeline = "";
    for (let i = lineage.length - 1; i >= 0; i--) {
      const lb = batches[i];
      timeline += `<div class="segment">${i === 0 ? "Produit fini" : "Matière première"} — lot #${lb.id} : ${A.esc(lb.productName)}</div><ul class="timeline">`;
      let transfers = 0;
      histories[i].forEach((ev, idx) => {
        const t = A.EVENT_TYPES[Number(ev.eventType)];
        const who = names[ev.actor];
        const alert = cold[i].get(idx);
        const failed = A.isFailedInspection(ev);
        const cls = t.key === "Recall" ? "recall" : failed || alert ? "alert" : t.key === "Inspection" ? "inspection" : "";
        const hasHash = ev.dataHash !== A.ZERO_HASH;
        // Le k-ième transfert d'un lot l'a confié au (k+1)-ième détenteur
        let to = "";
        if (t.key === "Transfer") {
          const addr = custodians[i][++transfers];
          const n = addr && names[addr];
          if (n) to = ` → <b>${A.esc(n.name)}</b> (${A.ROLE_LABELS[n.role] || ""})`;
        }
        timeline += `
          <li class="${cls}">
            <div class="dot">${t.icon}</div>
            <h3>${t.label}${to}</h3>
            <div class="meta">${A.fmtDate(ev.timestamp)} · ${A.esc(who?.name)} (${A.ROLE_LABELS[who?.role] || ""})${ev.location ? " · 📍 " + A.esc(ev.location) : ""}</div>
            ${alert ? `<div class="alert-msg">🌡️ ${A.esc(alert)}</div>` : ""}
            ${ev.details ? A.renderDetails(ev.details) : ""}
            ${hasHash ? `<div class="hash">Document ancré : ${ev.dataHash}</div>
                <label class="btn secondary small" style="display:inline-block;margin:4px 0 0;color:var(--green)">Vérifier un document
                <input type="file" class="hidden doc-check" data-hash="${ev.dataHash}"></label>` : ""}
          </li>`;
      });
      timeline += "</ul>";
    }

    const explorer = A.CFG.explorer
      ? `<p class="meta"><a target="_blank" href="${A.CFG.explorer}/address/${A.CFG.contractAddress}">Voir le contrat sur Etherscan ↗</a></p>` : "";
    const investigate = `<p class="meta"><a href="inspect.html?batch=${b.id}">🔍 Enquête inspecteur : origine et produits liés à ce lot →</a></p>`;
    return banner + product + `<div class="card"><h2>📜 Historique de provenance</h2>${timeline}${investigate}${explorer}
      <p class="hash">Contrat ${A.CFG.contractAddress} · réseau ${A.esc(A.CFG.network)} (chainId ${A.CFG.chainId})</p></div>`;
  }

  /** Le consommateur/inspecteur peut vérifier qu'un PDF (certificat, rapport labo) n'a pas été falsifié */
  function bindDocChecks() {
    document.querySelectorAll(".doc-check").forEach((inp) => {
      inp.addEventListener("change", async () => {
        const f = inp.files[0]; if (!f) return;
        const h = await A.hashFile(f);
        if (h.toLowerCase() === inp.dataset.hash.toLowerCase()) toast(`✅ « ${f.name} » correspond exactement au document ancré.`, "ok");
        else toast(`❌ « ${f.name} » ne correspond PAS : document modifié ou différent.`, "err");
        inp.value = "";
      });
    });
  }

  async function toggleScanner() {
    const reader = $("reader");
    if (scanner) { await scanner.stop().catch(() => {}); scanner = null; reader.classList.add("hidden"); return; }
    reader.classList.remove("hidden");
    scanner = new Html5Qrcode("reader");
    try {
      await scanner.start({ facingMode: "environment" }, { fps: 10, qrbox: 230 }, async (text) => {
        const m = text.match(/batch=(\d+)/) || text.match(/^(\d+)$/);
        await scanner.stop().catch(() => {}); scanner = null; reader.classList.add("hidden");
        if (m) show(m[1]); else toast("QR code non reconnu : " + text, "err");
      });
    } catch (e) {
      scanner = null; reader.classList.add("hidden");
      toast("Caméra indisponible (HTTPS ou localhost requis) : " + e, "err");
    }
  }

  $("searchBtn").onclick = () => show($("batchInput").value);
  $("batchInput").addEventListener("keydown", (e) => e.key === "Enter" && show(e.target.value));
  $("scanBtn").onclick = toggleScanner;

  const initial = new URLSearchParams(location.search).get("batch");
  if (initial) show(initial);
  else result.innerHTML = '<div class="card">Scanne le QR code présent sur l\'emballage ou saisis le numéro de lot.</div>';
})();
