/* Espace acteurs : écriture sur la blockchain via MetaMask + Web3.js */
(function () {
  const A = window.Agri;
  const $ = (id) => document.getElementById(id);
  let web3, contract, account, role = "NONE", participants = [];

  // ------------------------------------------------------------ UI helpers
  function toast(msg, kind = "") {
    const t = $("toast");
    t.textContent = msg; t.className = kind; clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.add("hidden"), 5000);
  }
  const formData = (form) => Object.fromEntries(new FormData(form).entries());
  async function docHash(form) {
    const f = form.querySelector('input[type="file"]')?.files[0];
    return f ? A.hashFile(f) : A.ZERO_HASH;
  }

  /**
   * Envoie une transaction : on la simule d'abord (eth_call) pour obtenir une
   * erreur claire avant d'ouvrir MetaMask, puis on l'envoie réellement.
   */
  async function tx(form, method, args, okMsg) {
    const btn = form.querySelector("button");
    btn.disabled = true;
    try {
      await A.readContract.methods[method](...args).call({ from: account });
      toast("Confirme la transaction dans MetaMask…");
      const receipt = await contract.methods[method](...args).send({ from: account });
      toast(typeof okMsg === "function" ? okMsg(receipt) : okMsg, "ok");
      form.reset();
      await refresh();
      return receipt;
    } catch (e) {
      console.error(e);
      toast(A.errorMessage(e), "err");
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------ Connexion
  async function connect() {
    if (!window.ethereum) return toast("MetaMask n'est pas installé.", "err");
    web3 = new Web3(window.ethereum);
    [account] = await window.ethereum.request({ method: "eth_requestAccounts" });
    account = account.toLowerCase();
    await ensureChain();
    contract = new web3.eth.Contract(A.CFG.abi, A.CFG.contractAddress);
    window.ethereum.on?.("accountsChanged", () => location.reload());
    window.ethereum.on?.("chainChanged", () => location.reload());
    $("connectBtn").textContent = "✅ " + A.short(account);
    await refresh();
  }

  async function ensureChain() {
    const hex = "0x" + A.CFG.chainId.toString(16);
    const current = await window.ethereum.request({ method: "eth_chainId" });
    if (current === hex) return;
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
    } catch (e) {
      if (e.code === 4902) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{ chainId: hex, chainName: A.CFG.network === "localhost" ? "Hardhat Local" : A.CFG.network,
            rpcUrls: [A.CFG.rpcUrl], nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 } }],
        });
      } else throw e;
    }
  }

  // ------------------------------------------------------------ Rafraîchissement
  async function refresh() {
    if (!account) return;
    const c = A.readContract.methods;
    role = await c.roleOf(account).call();
    const p = await c.participants(account).call();
    $("profileBody").innerHTML = `
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center">
        <span class="pill role">${A.ROLE_LABELS[role]}</span>
        <b>${A.esc(p.name || (role === "ADMIN" ? "Autorité de gestion du réseau" : "Compte non enregistré"))}</b>
        <span style="color:var(--muted)">${A.esc(p.location)}</span>
        <span class="hash">${account}</span>
      </div>
      ${role === "NONE" ? '<p style="color:var(--muted)">Ce compte n\'a pas encore de rôle : envoie une demande d\'inscription ci-dessous.</p>' : ""}`;

    const isChain = ["FARMER", "PROCESSOR", "DISTRIBUTOR", "RETAILER"].includes(role);
    document.querySelectorAll("[data-role]").forEach((el) => {
      const r = el.dataset.role;
      el.classList.toggle("hidden", !(r === role || (r === "CHAIN" && isChain) || (r === "ANY" && role !== "NONE")));
    });
    document.querySelectorAll("[data-only]").forEach((el) => {
      const show = el.dataset.only === role;
      if (el.tagName === "OPTION") { el.disabled = !show; el.hidden = !show; } else el.classList.toggle("hidden", !show);
    });

    await Promise.all([
      loadParticipants(), loadMyBatches(),
      role === "NONE" ? renderMyRequest() : null,
      role === "ADMIN" ? loadRequests() : null,
    ]);
  }

  // ------------------------------------------------------------ Demandes d'inscription
  /** Libellé d'un rôle à partir de son hash keccak256 (ex. FARMER_ROLE) */
  async function roleLabelOf(hash) {
    for (const k of Object.keys(roles)) {
      roles[k] ??= await A.readContract.methods[k]().call();
      if (roles[k] === hash) return A.ROLE_LABELS[k.replace("_ROLE", "")];
    }
    return "?";
  }

  async function renderMyRequest() {
    const r = await A.readContract.methods.registrationRequests(account).call();
    let html = "";
    if (r.pending) {
      html = `<div class="banner warn">⏳ Demande envoyée le ${A.fmtDate(r.requestedAt)} : <b>${A.esc(r.name)}</b>,
        ${await roleLabelOf(r.role)}. En attente de validation par l'administrateur.</div>`;
    } else if (Number(r.requestedAt) && r.rejectionReason) {
      html = `<div class="banner danger" style="font-size:.95rem">❌ Demande refusée : ${A.esc(r.rejectionReason)}
        <br><small style="font-weight:400">Tu peux corriger et renvoyer une demande.</small></div>`;
    }
    $("myRequest").innerHTML = html;
    $("fRequest").classList.toggle("hidden", !!r.pending);
  }

  async function loadRequests() {
    const res = await A.readContract.methods.getPendingRequests().call();
    const accounts = res.accounts || res[0], reqs = res.requests || res[1];
    const labels = await Promise.all(reqs.map((r) => roleLabelOf(r.role)));
    $("requestsTable").innerHTML = accounts.length ? `
      <table><thead><tr><th>Nom</th><th>Rôle demandé</th><th>Localisation</th><th>Adresse</th><th>Date</th><th></th></tr></thead><tbody>
      ${accounts.map((a, i) => `<tr>
        <td><b>${A.esc(reqs[i].name)}</b></td><td><span class="pill role">${labels[i]}</span></td>
        <td>${A.esc(reqs[i].location)}</td><td class="hash">${a}</td><td>${A.fmtDate(reqs[i].requestedAt)}</td>
        <td style="white-space:nowrap"><button class="btn small" data-approve="${a}" data-name="${A.esc(reqs[i].name)}">Approuver</button>
          <button class="btn danger small" data-reject="${a}" data-name="${A.esc(reqs[i].name)}">Refuser</button></td></tr>`).join("")}
      </tbody></table>` : '<p style="color:var(--muted)">Aucune demande en attente.</p>';
  }

  async function loadParticipants() {
    const addrs = await A.readContract.methods.getParticipants().call();
    participants = await Promise.all(addrs.map(async (addr) => {
      const [p, r] = await Promise.all([A.readContract.methods.participants(addr).call(), A.readContract.methods.roleOf(addr).call()]);
      return { addr, name: p.name, location: p.location, registered: p.registered, role: r };
    }));
    if (role === "ADMIN") renderParticipants();
    const rank = { FARMER: 1, PROCESSOR: 2, DISTRIBUTOR: 3, RETAILER: 4 };
    const mine = rank[role] || 0;
    $("recipientSelect").innerHTML = participants
      .filter((p) => rank[p.role] >= mine && p.addr.toLowerCase() !== account.toLowerCase())
      .map((p) => `<option value="${p.addr}">${A.esc(p.name)} — ${A.ROLE_LABELS[p.role]}</option>`).join("")
      || "<option disabled>Aucun acteur en aval enregistré</option>";
  }

  function renderParticipants() {
    $("participantsTable").innerHTML = participants.length ? `
      <table><thead><tr><th>Nom</th><th>Rôle</th><th>Localisation</th><th>Adresse</th><th></th></tr></thead><tbody>
      ${participants.map((p) => `<tr>
        <td><b>${A.esc(p.name)}</b></td>
        <td>${p.registered ? `<span class="pill role">${A.ROLE_LABELS[p.role]}</span>` : '<span class="pill danger">Révoqué</span>'}</td>
        <td>${A.esc(p.location)}</td><td class="hash">${p.addr}</td>
        <td style="white-space:nowrap">${p.registered ? `
          <button class="btn secondary small" data-edit="${p.addr}">Modifier</button>
          <button class="btn danger small" data-revoke="${p.addr}">Révoquer</button>` : ""}</td></tr>`).join("")}
      </tbody></table>` : '<p style="color:var(--muted)">Aucun acteur enregistré.</p>';
  }

  /** Transaction déclenchée par un bouton (et non par un formulaire) */
  async function txButton(btn, method, args, okMsg) {
    const fake = { querySelector: () => btn, reset() {} };
    return tx(fake, method, args, okMsg);
  }

  async function loadMyBatches() {
    const ids = [...new Set((await A.readContract.methods.getBatchesByActor(account).call()).map(Number))];
    const batches = await Promise.all(ids.map((id) => A.readContract.methods.getBatch(id).call()));
    const held = batches.filter((b) => b.currentHolder.toLowerCase() === account.toLowerCase() && Number(b.status) === 0);

    document.querySelectorAll(".heldSelect").forEach((sel) => {
      sel.innerHTML = held.map((b) => `<option value="${b.id}">#${b.id} — ${A.esc(b.productName)}</option>`).join("")
        || "<option disabled value=''>Aucun lot actif en ta possession</option>";
    });

    $("myBatches").innerHTML = batches.length ? `
      <table><thead><tr><th>Lot</th><th>Produit</th><th>Quantité</th><th>Statut</th><th>Détenteur</th><th></th></tr></thead><tbody>
      ${batches.reverse().map((b) => {
        const s = A.STATUS[Number(b.status)];
        const h = participants.find((p) => p.addr.toLowerCase() === b.currentHolder.toLowerCase());
        return `<tr><td>#${b.id}${Number(b.parentBatchId) ? ` <small style="color:var(--muted)">← #${b.parentBatchId}</small>` : ""}</td>
          <td>${A.esc(b.productName)}</td><td>${b.quantity} ${A.esc(b.unit)}</td>
          <td><span class="pill ${s.cls}">${s.label}</span></td>
          <td>${A.esc(h ? h.name : A.short(b.currentHolder))}</td>
          <td style="white-space:nowrap"><button class="btn small" data-qr="${b.id}" data-name="${A.esc(b.productName)}">QR</button>
            <a class="btn secondary small" target="_blank" href="verify.html?batch=${b.id}">Voir</a></td></tr>`;
      }).join("")}</tbody></table>` : '<p style="color:var(--muted)">Aucun lot pour l\'instant.</p>';
  }

  // ------------------------------------------------------------ QR codes
  function openQr(id, name) {
    const url = A.verifyUrl(id);
    const label = $("qrLabel");
    label.innerHTML = `<b>${A.esc(name)}</b><br><small>Lot #${id} — Scannez pour vérifier la provenance</small><br>`;
    label.appendChild(A.qrCanvas(url));
    $("qrUrl").textContent = url;
    $("qrModal").classList.remove("hidden");
    $("qrDownload").onclick = () => {
      // Étiquette prête à imprimer : titre + QR
      const qr = label.querySelector("canvas");
      const c = document.createElement("canvas");
      c.width = qr.width + 40; c.height = qr.height + 90;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#1d2a1f"; ctx.textAlign = "center";
      ctx.font = "bold 18px sans-serif"; ctx.fillText(name, c.width / 2, 30);
      ctx.font = "13px sans-serif"; ctx.fillText(`Lot #${id} · AgriTrace`, c.width / 2, 52);
      ctx.drawImage(qr, 20, 66);
      const a = document.createElement("a");
      a.download = `qr-lot-${id}.png`; a.href = c.toDataURL("image/png"); a.click();
    };
  }

  // ------------------------------------------------------------ Formulaires
  const roles = { FARMER_ROLE: null, PROCESSOR_ROLE: null, DISTRIBUTOR_ROLE: null, RETAILER_ROLE: null, INSPECTOR_ROLE: null };

  $("fRegister").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target);
    if (!A.readWeb3.utils.isAddress(d.account)) return toast("Adresse invalide.", "err");
    roles[d.role] ??= await A.readContract.methods[d.role]().call();
    await tx(e.target, "registerParticipant", [d.account, roles[d.role], d.name, d.location], `${d.name} enregistré.`);
  };

  $("fRequest").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target);
    roles[d.role] ??= await A.readContract.methods[d.role]().call();
    await tx(e.target, "requestRegistration", [roles[d.role], d.name, d.location], "Demande envoyée ✔ — l'administrateur doit la valider.");
  };

  $("fCreate").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target); const h = await docHash(e.target);
    await tx(e.target, "createBatch", [d.productName, d.origin, d.quantity, d.unit, d.details, h],
      (r) => `Lot #${r.events.BatchCreated.returnValues.batchId} créé ✔ — génère son QR dans « Mes lots ».`);
  };

  $("fDerive").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target); const h = await docHash(e.target);
    if (!d.parent) return toast("Aucun lot source.", "err");
    const consume = e.target.consumeParent.checked;
    await tx(e.target, "createDerivedBatch", [d.parent, d.productName, d.quantity, d.unit, d.location, d.details, h, consume],
      (r) => `Lot transformé #${r.events.BatchCreated.returnValues.batchId} créé ✔`);
  };

  $("fEvent").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target); const h = await docHash(e.target);
    if (!d.batch) return toast("Aucun lot sélectionné.", "err");
    await tx(e.target, "addTraceEvent", [d.batch, d.type, d.location, d.details, h], "Événement enregistré ✔");
  };

  $("fTransfer").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target);
    if (!d.batch || !d.to) return toast("Lot ou destinataire manquant.", "err");
    await tx(e.target, "transferCustody", [d.batch, d.to, d.location, d.details], "Garde transférée ✔");
  };

  $("fSold").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target);
    await tx(e.target, "markSold", [d.batch, d.location], "Lot marqué vendu ✔");
  };

  $("fInspect").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target); const h = await docHash(e.target);
    await tx(e.target, "recordInspection", [d.batch, d.passed === "1", d.location, d.details, h], "Inspection enregistrée ✔");
  };

  $("fRecall").onsubmit = async (e) => {
    e.preventDefault(); const d = formData(e.target); const h = await docHash(e.target);
    const kids = (await A.readContract.methods.getDescendants(d.batch).call().catch(() => [])).map(Number);
    const extra = kids.length ? `

${kids.length} lot(s) dérivé(s) seront aussi rappelés : ${kids.map((k) => "#" + k).join(", ")}.` : "";
    if (!confirm(`Rappeler définitivement le lot #${d.batch} ?${extra}

Cette action est irréversible.`)) return;
    await tx(e.target, "recallBatch", [d.batch, d.reason, h], `Lot #${d.batch} rappelé ⛔`);
  };

  // ------------------------------------------------------------ Divers
  $("connectBtn").onclick = () => connect().catch((e) => toast(A.errorMessage(e), "err"));
  $("refreshBtn").onclick = refresh;
  $("requestsTable").addEventListener("click", async (e) => {
    const ok = e.target.closest("[data-approve]"), no = e.target.closest("[data-reject]");
    if (ok) {
      if (!confirm(`Approuver ${ok.dataset.name} ? Il recevra le rôle demandé.`)) return;
      await txButton(ok, "approveRegistration", [ok.dataset.approve], `${ok.dataset.name} inscrit ✔`);
    } else if (no) {
      const reason = prompt(`Motif du refus pour ${no.dataset.name} :`, "Informations insuffisantes");
      if (reason === null) return;
      await txButton(no, "rejectRegistration", [no.dataset.reject, reason], "Demande refusée.");
    }
  });
  $("participantsTable").addEventListener("click", async (e) => {
    const edit = e.target.closest("[data-edit]"), revoke = e.target.closest("[data-revoke]");
    if (edit) {
      const p = participants.find((x) => x.addr === edit.dataset.edit);
      const name = prompt("Nouveau nom :", p.name); if (name === null) return;
      const location = prompt("Nouvelle localisation :", p.location); if (location === null) return;
      await txButton(edit, "updateParticipant", [p.addr, name, location], `${name} mis à jour.`);
    } else if (revoke) {
      const p = participants.find((x) => x.addr === revoke.dataset.revoke);
      if (!confirm(`Révoquer ${p.name} ? Il ne pourra plus rien enregistrer sur la blockchain.`)) return;
      await txButton(revoke, "revokeParticipant", [p.addr], `${p.name} révoqué.`);
    }
  });
  $("myBatches").addEventListener("click", (e) => {
    const b = e.target.closest("[data-qr]"); if (b) openQr(b.dataset.qr, b.dataset.name);
  });
  $("qrClose").onclick = () => $("qrModal").classList.add("hidden");
  $("qrBase").value = A.verifyUrl(0).replace(/verify\.html.*$/, "");
  $("qrBaseSave").onclick = () => {
    try { localStorage.setItem("qrBaseUrl", $("qrBase").value.trim()); toast("URL enregistrée.", "ok"); }
    catch (_) { toast("Impossible d'enregistrer (stockage indisponible).", "err"); }
  };

  // Reconnexion silencieuse si déjà autorisé
  window.ethereum?.request({ method: "eth_accounts" }).then((a) => a.length && connect()).catch(() => {});
})();
