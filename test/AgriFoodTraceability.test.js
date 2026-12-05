const { expect } = require("chai");
const { ethers } = require("hardhat");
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
    it("exposes participant info and role", async function () {
      const { c, farmer } = await loadFixture(deployFixture);
      expect((await c.participants(farmer.address)).name).to.equal("Ferme");
      expect(await c.roleOf(farmer.address)).to.equal("FARMER");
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
      await c.connect(processor).createDerivedBatch(1, "Sauce tomate", 800, "bocaux", "Usine", "Recette A", NOHASH);
      const child = await c.getBatch(2);
      expect(child.parentBatchId).to.equal(1);
      expect(child.origin).to.equal("Ferme, Agadir");
      expect((await c.getBatch(1)).status).to.equal(STATUS.Sold);
      expect(await c.getLineage(2)).to.deep.equal([2n, 1n]);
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
      await c.connect(processor).createDerivedBatch(1, "Sauce", 800, "bocaux", "Usine", "", NOHASH);
      await c.connect(processor).createDerivedBatch(2, "Pizza", 100, "unites", "Usine", "", NOHASH);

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
