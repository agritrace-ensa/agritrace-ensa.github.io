const { ethers } = require("hardhat");
const { expect } = require("chai");
// Sous Windows, le projet peut être chargé à la fois via "c:\" et "C:\" (Git Bash,
// VS Code…) : Node voit alors deux copies de chai, et seule celle chargée par
// hardhat.config.js connaît .emit / .revertedWith… On enregistre donc aussi les
// matchers Hardhat sur le chai de ce fichier (sans effet si c'est la même copie).
require("@nomicfoundation/hardhat-chai-matchers/internal/add-chai-matchers");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

const EV = {
  Harvest: 0, Processing: 1, QualityCheck: 2, Storage: 3, Transfer: 4, Shipment: 5,
  Reception: 6, OnSale: 7, Sold: 8, Inspection: 9, Recall: 10,
};
const STATUS = { Active: 0, Recalled: 1, Sold: 2 };
const NOHASH = ethers.ZeroHash;

describe("AgriFoodTraceability", function () {
  async function deployFixture() {
    const [admin, farmer, processor, distributor, retailer, inspector, stranger] = await ethers.getSigners();
    const C = await ethers.getContractFactory("AgriFoodTraceability");
    const c = await C.deploy(admin.address);

    const R = {
      FARMER: await c.FARMER_ROLE(), PROCESSOR: await c.PROCESSOR_ROLE(),
      DISTRIBUTOR: await c.DISTRIBUTOR_ROLE(), RETAILER: await c.RETAILER_ROLE(),
      INSPECTOR: await c.INSPECTOR_ROLE(),
    };
    await c.registerParticipant(farmer.address, R.FARMER, "Ferme", "Agadir");
    await c.registerParticipant(processor.address, R.PROCESSOR, "Usine", "Agadir");
    await c.registerParticipant(distributor.address, R.DISTRIBUTOR, "Transport", "Tanger");
    await c.registerParticipant(retailer.address, R.RETAILER, "Magasin", "Tetouan");
    await c.registerParticipant(inspector.address, R.INSPECTOR, "Inspecteur", "Tetouan");
    return { c, R, admin, farmer, processor, distributor, retailer, inspector, stranger };
  }

  async function withBatch() {
    const f = await deployFixture();
    await f.c.connect(f.farmer).createBatch("Tomates", "Ferme, Agadir", 500, "kg", "Recolte", ethers.id("cert-bio"));
    return f;
  }

  describe("Administration", function () {
    it("only admin can register participants", async function () {
      const { c, R, stranger } = await loadFixture(deployFixture);
      await expect(c.connect(stranger).registerParticipant(stranger.address, R.FARMER, "x", "y"))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
    });
    it("rejects unknown roles", async function () {
      const { c, stranger } = await loadFixture(deployFixture);
      await expect(c.registerParticipant(stranger.address, ethers.id("HACKER"), "x", "y")).to.be.revertedWith("Unknown role");
    });
    it("an actor has a single role: changing it requires revoking first", async function () {
      const { c, R, farmer } = await loadFixture(deployFixture);
      await expect(c.registerParticipant(farmer.address, R.INSPECTOR, "Ferme", "Agadir"))
        .to.be.revertedWithCustomError(c, "AlreadyRegistered").withArgs(farmer.address);
      expect(await c.hasRole(R.INSPECTOR, farmer.address)).to.equal(false);
      await c.revokeParticipant(farmer.address);
      await c.registerParticipant(farmer.address, R.INSPECTOR, "Ferme", "Agadir");
      expect(await c.roleOf(farmer.address)).to.equal("INSPECTOR");
      expect(await c.hasRole(R.FARMER, farmer.address)).to.equal(false);
    });
    it("lists every participant once, including revoked and re-registered ones", async function () {
      const { c, R, farmer, processor, distributor, retailer, inspector, stranger } = await loadFixture(deployFixture);
      const initial = [farmer, processor, distributor, retailer, inspector].map((s) => s.address);
      expect(await c.getParticipants()).to.deep.equal(initial);
      await c.revokeParticipant(farmer.address);
      expect(await c.getParticipants()).to.deep.equal(initial);
      await c.registerParticipant(farmer.address, R.FARMER, "Ferme", "Agadir");
      await c.connect(stranger).requestRegistration(R.FARMER, "Ferme Atlas", "Ifrane");
      expect(await c.getParticipants()).to.deep.equal(initial); // une demande n'est pas une inscription
      await c.approveRegistration(stranger.address);
      expect(await c.getParticipants()).to.deep.equal([...initial, stranger.address]);
    });
    it("exposes participant info and role", async function () {
      const { c, farmer } = await loadFixture(deployFixture);
      expect((await c.participants(farmer.address)).name).to.equal("Ferme");
      expect(await c.roleOf(farmer.address)).to.equal("FARMER");
    });
    it("admin updates a participant's name and location", async function () {
      const { c, farmer, stranger } = await loadFixture(deployFixture);
      await expect(c.updateParticipant(farmer.address, "Ferme Bio", "Taroudant"))
        .to.emit(c, "ParticipantUpdated").withArgs(farmer.address, "Ferme Bio", "Taroudant");
      const p = await c.participants(farmer.address);
      expect(p.name).to.equal("Ferme Bio");
      expect(p.location).to.equal("Taroudant");
      await expect(c.updateParticipant(stranger.address, "x", "y")).to.be.revertedWithCustomError(c, "NotRegistered");
      await expect(c.connect(farmer).updateParticipant(farmer.address, "x", "y"))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
    });
    it("revoked participant loses every write right, even on a batch it holds", async function () {
      const { c, farmer, processor } = await loadFixture(withBatch);
      await expect(c.revokeParticipant(farmer.address)).to.emit(c, "ParticipantRevoked").withArgs(farmer.address);
      expect(await c.roleOf(farmer.address)).to.equal("NONE");
      expect((await c.participants(farmer.address)).registered).to.equal(false);
      expect((await c.participants(farmer.address)).name).to.equal("Ferme"); // reste lisible dans l'historique
      await expect(c.connect(farmer).createBatch("X", "Y", 1, "kg", "", NOHASH))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
      await expect(c.connect(farmer).addTraceEvent(1, EV.Storage, "x", "y", NOHASH))
        .to.be.revertedWithCustomError(c, "NotRegistered");
      await expect(c.connect(farmer).transferCustody(1, processor.address, "x", ""))
        .to.be.revertedWithCustomError(c, "NotRegistered");
      await expect(c.revokeParticipant(farmer.address)).to.be.revertedWithCustomError(c, "NotRegistered");
    });
  });

  describe("Registration requests", function () {
    it("an actor requests a role and the admin approves it", async function () {
      const { c, R, stranger } = await loadFixture(deployFixture);
      await expect(c.connect(stranger).requestRegistration(R.DISTRIBUTOR, "Atlas Transport", "Fes"))
        .to.emit(c, "RegistrationRequested").withArgs(stranger.address, R.DISTRIBUTOR, "Atlas Transport");
      expect(await c.roleOf(stranger.address)).to.equal("NONE");
      const [accounts, reqs] = await c.getPendingRequests();
      expect(accounts).to.deep.equal([stranger.address]);
      expect(reqs[0].name).to.equal("Atlas Transport");

      await expect(c.approveRegistration(stranger.address))
        .to.emit(c, "ParticipantRegistered").withArgs(stranger.address, R.DISTRIBUTOR, "Atlas Transport");
      expect(await c.roleOf(stranger.address)).to.equal("DISTRIBUTOR");
      expect((await c.participants(stranger.address)).location).to.equal("Fes");
      expect((await c.getPendingRequests())[0]).to.deep.equal([]);
    });
    it("the admin rejects a request with a reason, and the actor can ask again", async function () {
      const { c, R, stranger } = await loadFixture(deployFixture);
      await c.connect(stranger).requestRegistration(R.INSPECTOR, "Faux inspecteur", "?");
      await expect(c.rejectRegistration(stranger.address, "Agrement introuvable"))
        .to.emit(c, "RegistrationRejected").withArgs(stranger.address, "Agrement introuvable");
      const r = await c.registrationRequests(stranger.address);
      expect(r.pending).to.equal(false);
      expect(r.rejectionReason).to.equal("Agrement introuvable");
      expect(await c.roleOf(stranger.address)).to.equal("NONE");
      await expect(c.approveRegistration(stranger.address)).to.be.revertedWithCustomError(c, "NoPendingRequest");

      await c.connect(stranger).requestRegistration(R.FARMER, "Ferme Atlas", "Ifrane");
      expect((await c.registrationRequests(stranger.address)).rejectionReason).to.equal("");
      expect((await c.getPendingRequests())[0]).to.deep.equal([stranger.address]); // pas de doublon
    });
    it("only the admin decides, and only on pending requests", async function () {
      const { c, R, stranger, farmer } = await loadFixture(deployFixture);
      await c.connect(stranger).requestRegistration(R.FARMER, "Ferme", "Agadir");
      await expect(c.connect(stranger).approveRegistration(stranger.address))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
      await expect(c.connect(farmer).rejectRegistration(stranger.address, "x"))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
      await expect(c.approveRegistration(farmer.address)).to.be.revertedWithCustomError(c, "NoPendingRequest");
      // inscrit directement pendant que sa demande attendait : l'approbation ne lui donne pas un 2e rôle
      await c.registerParticipant(stranger.address, R.RETAILER, "Magasin", "Rabat");
      await expect(c.approveRegistration(stranger.address)).to.be.revertedWithCustomError(c, "AlreadyRegistered");
      await c.rejectRegistration(stranger.address, "Deja inscrit");
      expect(await c.roleOf(stranger.address)).to.equal("RETAILER");
    });
    it("rejects requests from registered actors, unknown roles and empty names", async function () {
      const { c, R, farmer, stranger } = await loadFixture(deployFixture);
      await expect(c.connect(farmer).requestRegistration(R.RETAILER, "x", "y"))
        .to.be.revertedWithCustomError(c, "AlreadyRegistered");
      await expect(c.connect(stranger).requestRegistration(ethers.id("ADMIN"), "x", "y")).to.be.revertedWith("Unknown role");
      await expect(c.connect(stranger).requestRegistration(R.FARMER, "", "y")).to.be.revertedWith("Name required");
    });
  });

  describe("Batch creation", function () {
    it("farmer creates a batch with a Harvest event", async function () {
      const { c, farmer } = await loadFixture(deployFixture);
      await expect(c.connect(farmer).createBatch("Tomates", "Agadir", 500, "kg", "ok", NOHASH))
        .to.emit(c, "BatchCreated").withArgs(1, farmer.address, "Tomates", 0);
      const b = await c.getBatch(1);
      expect(b.currentHolder).to.equal(farmer.address);
      expect(b.status).to.equal(STATUS.Active);
      const h = await c.getHistory(1);
      expect(h.length).to.equal(1);
      expect(h[0].eventType).to.equal(EV.Harvest);
    });
    it("non-farmer cannot create a batch", async function () {
      const { c, retailer } = await loadFixture(deployFixture);
      await expect(c.connect(retailer).createBatch("X", "Y", 1, "kg", "", NOHASH))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
    });
    it("reverts on unknown batch", async function () {
      const { c } = await loadFixture(deployFixture);
      await expect(c.getBatch(42)).to.be.revertedWithCustomError(c, "BatchNotFound");
    });
  });

  describe("Events and custody", function () {
    it("holder adds events, others cannot", async function () {
      const { c, farmer, processor } = await loadFixture(withBatch);
      await c.connect(farmer).addTraceEvent(1, EV.Storage, "Agadir", '{"tempC":8}', NOHASH);
      expect(await c.getHistoryLength(1)).to.equal(2);
      await expect(c.connect(processor).addTraceEvent(1, EV.Storage, "x", "y", NOHASH))
        .to.be.revertedWithCustomError(c, "NotCurrentHolder");
    });
    it("reserved event types cannot be added manually", async function () {
      const { c, farmer } = await loadFixture(withBatch);
      for (const t of [EV.Harvest, EV.Transfer, EV.Inspection, EV.Recall, EV.Sold]) {
        await expect(c.connect(farmer).addTraceEvent(1, t, "x", "y", NOHASH))
          .to.be.revertedWithCustomError(c, "InvalidEventType");
      }
    });
    it("custody moves downstream through the full chain", async function () {
      const { c, farmer, processor, distributor, retailer } = await loadFixture(withBatch);
      await expect(c.connect(farmer).transferCustody(1, processor.address, "Agadir", ""))
        .to.emit(c, "CustodyTransferred").withArgs(1, farmer.address, processor.address);
      await c.connect(processor).transferCustody(1, distributor.address, "Agadir", "");
      await c.connect(distributor).transferCustody(1, retailer.address, "Tetouan", "");
      await c.connect(retailer).addTraceEvent(1, EV.OnSale, "Tetouan", "Rayon frais", NOHASH);
      await c.connect(retailer).markSold(1, "Tetouan");
      expect((await c.getBatch(1)).status).to.equal(STATUS.Sold);
      expect(await c.getBatchesByActor(retailer.address)).to.deep.equal([1n]);
    });
    it("custody cannot go upstream or to non-actors", async function () {
      const { c, farmer, processor, distributor, stranger, inspector } = await loadFixture(withBatch);
      await c.connect(farmer).transferCustody(1, distributor.address, "", "");
      await expect(c.connect(distributor).transferCustody(1, processor.address, "", ""))
        .to.be.revertedWithCustomError(c, "InvalidRecipient");
      await expect(c.connect(distributor).transferCustody(1, stranger.address, "", ""))
        .to.be.revertedWithCustomError(c, "InvalidRecipient");
      await expect(c.connect(distributor).transferCustody(1, inspector.address, "", ""))
        .to.be.revertedWithCustomError(c, "InvalidRecipient");
    });
    it("only retailer can put a batch on sale", async function () {
      const { c, farmer } = await loadFixture(withBatch);
      await expect(c.connect(farmer).addTraceEvent(1, EV.OnSale, "x", "y", NOHASH))
        .to.be.revertedWithCustomError(c, "InvalidEventType");
    });
  });

  describe("Processing (derived batches)", function () {
    it("processor creates a derived batch and parent is consumed", async function () {
      const { c, farmer, processor } = await loadFixture(withBatch);
      await c.connect(farmer).transferCustody(1, processor.address, "", "");
      await c.connect(processor).createDerivedBatch(1, "Sauce tomate", 800, "bocaux", "Usine", "Recette A", NOHASH, true);
      const child = await c.getBatch(2);
      expect(child.parentBatchId).to.equal(1);
      expect(child.origin).to.equal("Ferme, Agadir");
      expect((await c.getBatch(1)).status).to.equal(STATUS.Sold);
      expect(await c.getLineage(2)).to.deep.equal([2n, 1n]);
    });
    it("one batch can produce several products when not fully consumed", async function () {
      const { c, farmer, processor } = await loadFixture(withBatch);
      await c.connect(farmer).transferCustody(1, processor.address, "", "");
      await c.connect(processor).createDerivedBatch(1, "Sauce", 800, "bocaux", "Usine", "", NOHASH, false);
      expect((await c.getBatch(1)).status).to.equal(STATUS.Active);
      await c.connect(processor).createDerivedBatch(1, "Ketchup", 300, "flacons", "Usine", "", NOHASH, true);
      expect((await c.getBatch(1)).status).to.equal(STATUS.Sold);
      expect(await c.getChildren(1)).to.deep.equal([2n, 3n]);
      await expect(c.connect(processor).createDerivedBatch(1, "Soupe", 1, "x", "Usine", "", NOHASH, false))
        .to.be.revertedWithCustomError(c, "BatchNotActive");
    });
  });

  describe("Contamination investigation", function () {
    // Arbre : 1 Lait -> 2 Yaourt -> 4 Yaourt aux fruits
    //                 -> 3 Fromage
    //         5 Lait (autre ferme, sans lien)
    async function treeFixture() {
      const f = await deployFixture();
      const { c, farmer, processor, distributor, retailer } = f;
      await c.connect(farmer).createBatch("Lait", "Ferme", 1000, "L", "", NOHASH);
      await c.connect(farmer).transferCustody(1, processor.address, "Ferme", "");
      await c.connect(processor).createDerivedBatch(1, "Yaourt", 2000, "pots", "Usine", "", NOHASH, false);
      await c.connect(processor).createDerivedBatch(1, "Fromage", 100, "pieces", "Usine", "", NOHASH, true);
      await c.connect(processor).createDerivedBatch(2, "Yaourt fruits", 500, "pots", "Usine", "", NOHASH, false);
      await c.connect(farmer).createBatch("Lait", "Autre ferme", 500, "L", "", NOHASH);
      await c.connect(processor).transferCustody(3, distributor.address, "Usine", "");
      await c.connect(distributor).transferCustody(3, retailer.address, "Entrepot", "");
      return f;
    }
    it("lists direct children and all descendants", async function () {
      const { c } = await loadFixture(treeFixture);
      expect(await c.getChildren(1)).to.deep.equal([2n, 3n]);
      expect(await c.getDescendants(1)).to.deep.equal([2n, 4n, 3n]);
      expect(await c.getDescendants(2)).to.deep.equal([4n]);
      expect(await c.getDescendants(5)).to.deep.equal([]);
      expect(await c.getLineage(4)).to.deep.equal([4n, 2n, 1n]);
    });
    it("records every successive holder of a batch", async function () {
      const { c, farmer, processor, distributor, retailer } = await loadFixture(treeFixture);
      expect(await c.getCustodians(1)).to.deep.equal([farmer.address, processor.address]);
      expect(await c.getCustodians(3)).to.deep.equal([processor.address, distributor.address, retailer.address]);
    });
    it("returns batches by range for dashboards", async function () {
      const { c } = await loadFixture(treeFixture);
      const all = await c.getBatches(0, 999);
      expect(all.length).to.equal(5);
      expect(all[4].origin).to.equal("Autre ferme");
      expect((await c.getBatches(2, 3)).map((b) => b.productName)).to.deep.equal(["Yaourt", "Fromage"]);
      expect(await c.getBatches(9, 12)).to.deep.equal([]);
    });
    it("recalling the source blocks the whole tree but not unrelated batches", async function () {
      const { c, inspector } = await loadFixture(treeFixture);
      await c.connect(inspector).recallBatch(1, "Listeria", NOHASH);
      for (const id of [1, 2, 3, 4]) expect((await c.getBatch(id)).status).to.equal(STATUS.Recalled);
      expect((await c.getBatch(5)).status).to.equal(STATUS.Active);
      const h = await c.getHistory(4);
      expect(h[h.length - 1].details).to.equal("Lot parent #2 rappele: Listeria");
    });
    it("recalling a branch leaves its parent and siblings untouched", async function () {
      const { c, inspector } = await loadFixture(treeFixture);
      await c.connect(inspector).recallBatch(2, "Pots defectueux", NOHASH);
      expect((await c.getBatch(2)).status).to.equal(STATUS.Recalled);
      expect((await c.getBatch(4)).status).to.equal(STATUS.Recalled);
      expect((await c.getBatch(1)).status).to.equal(STATUS.Sold); // consommé par le fromage, pas rappelé
      expect((await c.getBatch(3)).status).to.equal(STATUS.Active);
      // rappel du parent ensuite : la branche déjà rappelée n'est pas rappelée deux fois
      await c.connect(inspector).recallBatch(1, "Listeria", NOHASH);
      expect((await c.getHistory(4)).filter((e) => e.eventType === BigInt(EV.Recall)).length).to.equal(1);
      await expect(c.connect(inspector).recallBatch(1, "x", NOHASH)).to.be.revertedWithCustomError(c, "AlreadyRecalled");
    });
    it("recall gas does not grow with the number of unrelated batches", async function () {
      const { c, farmer, inspector } = await loadFixture(withBatch);
      const gasOf = async (p) => (await (await p).wait()).gasUsed;
      for (let i = 0; i < 30; i++) await c.connect(farmer).createBatch("Lot", "Ferme", 1, "kg", "", NOHASH);
      const early = await gasOf(c.connect(inspector).recallBatch(1, "x", NOHASH));
      const late = await gasOf(c.connect(inspector).recallBatch(31, "x", NOHASH));
      // Ancienne version : le rappel du lot #1 parcourait les 30 lots suivants.
      expect(early).to.be.lessThan(late + 5000n);
    });
  });

  describe("Inspection and recall", function () {
    it("inspector records inspections", async function () {
      const { c, inspector } = await loadFixture(withBatch);
      await c.connect(inspector).recordInspection(1, true, "Agadir", "Residus pesticides OK", ethers.id("rapport"));
      const h = await c.getHistory(1);
      expect(h[1].eventType).to.equal(EV.Inspection);
      expect(h[1].details).to.contain("[CONFORME]");
    });
    it("recall blocks the batch and propagates to derived batches", async function () {
      const { c, farmer, processor, inspector } = await loadFixture(withBatch);
      await c.connect(farmer).transferCustody(1, processor.address, "", "");
      await c.connect(processor).createDerivedBatch(1, "Sauce", 800, "bocaux", "Usine", "", NOHASH, true);
      await c.connect(processor).createDerivedBatch(2, "Pizza", 100, "unites", "Usine", "", NOHASH, true);

      await expect(c.connect(inspector).recallBatch(1, "Salmonelle", NOHASH)).to.emit(c, "BatchRecalled");
      for (const id of [1, 2, 3]) expect((await c.getBatch(id)).status).to.equal(STATUS.Recalled);
      await expect(c.connect(processor).addTraceEvent(3, EV.Storage, "x", "y", NOHASH))
        .to.be.revertedWithCustomError(c, "BatchNotActive");
    });
    it("non-inspector cannot recall", async function () {
      const { c, farmer } = await loadFixture(withBatch);
      await expect(c.connect(farmer).recallBatch(1, "x", NOHASH))
        .to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
    });
  });
});
