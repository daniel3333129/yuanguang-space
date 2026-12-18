const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ENGINE_EXTS = {
  html: [".html", ".htm", ".zip"],
  godot: [".zip", ".pck", ".exe", ".apk"],
};

function createSpace2Store({ dataDir, authReq, adminToken }) {
  const filePath = path.join(dataDir, "space_store.json");
  const uploadDir = path.join(dataDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const store = {
    meta: { t0: Date.now(), legacySync: false },
    codes: {},
    games: [],
    articles: [],
    libraries: {},
    favorites: {},
    txs: {},
  };

  if (fs.existsSync(filePath)) {
    try { Object.assign(store, JSON.parse(fs.readFileSync(filePath, "utf8"))); } catch (_) {}
  }

  let queue = Promise.resolve();
  const save = () => {
    const raw = JSON.stringify(store, null, 2);
    queue = queue.then(() => fs.promises.writeFile(filePath, raw, "utf8"));
    return queue;
  };

  const isAdmin = (req) => String(req.headers["x-admin-token"] || "") === adminToken;

  function mount(app, usersApi) {
    app.get("/api/space/meta", (_req, res) => {
      res.json({ ok: true, meta: store.meta, games: store.games, articles: store.articles });
    });

    app.post("/api/space/meta", async (req, res) => {
      if (!isAdmin(req)) return res.status(403).json({ error: "FORBIDDEN" });
      if (typeof req.body.legacySync === "boolean") store.meta.legacySync = req.body.legacySync;
      if (req.body.cutT0) store.meta.t0 = Date.now();
      await save();
      res.json({ ok: true, meta: store.meta });
    });

    app.post("/api/space/codes/issue", async (req, res) => {
      if (!isAdmin(req)) return res.status(403).json({ error: "FORBIDDEN" });
      const fen = Math.max(0, Math.round(Number(req.body.amountFen) || 0));
      const source = req.body.source === "daily_shop" ? "daily_shop" : "manual_wechat";
      if (!fen) return res.status(400).json({ error: "INVALID_AMOUNT" });
      const code = "YG-" + crypto.randomBytes(5).toString("hex").toUpperCase();
      store.codes[code] = { code, fen, source, usedBy: null, usedAt: null };
      await save();
      res.json({ ok: true, code, fen, source });
    });

    app.post("/api/space/codes/redeem", async (req, res) => {
      const u = authReq(req);
      if (!u) return res.status(401).json({ error: "UNAUTHORIZED" });
      const code = String(req.body.code || "").trim().toUpperCase();
      const row = store.codes[code];
      if (!row || row.usedBy) return res.status(400).json({ error: "INVALID_OR_USED" });

      row.usedBy = u.id;
      row.usedAt = Date.now();
      u.balanceFen = (u.balanceFen || 0) + row.fen;
      const list = store.txs[u.id] || (store.txs[u.id] = []);
      list.unshift({ id: crypto.randomUUID(), deltaFen: row.fen, label: `兑换 ${code}`, time: Date.now() });

      await usersApi.save();
      await save();
      res.json({ ok: true, balanceFen: u.balanceFen, txs: list.slice(0, 50) });
    });

    app.post("/api/space/games", async (req, res) => {
      const u = authReq(req);
      if (!u) return res.status(401).json({ error: "UNAUTHORIZED" });
      const engine = String(req.body.engine || "").toLowerCase();
      const fileName = path.basename(String(req.body.fileName || ""));
      const ext = path.extname(fileName).toLowerCase();
      if (!ENGINE_EXTS[engine]?.includes(ext)) return res.status(400).json({ error: "ENGINE_FILE_MISMATCH" });

      const buf = Buffer.from(String(req.body.base64 || "").replace(/^data:[^;]+;base64,/, ""), "base64");
      if (!buf.length) return res.status(400).json({ error: "EMPTY_FILE" });

      const id = "g_" + crypto.randomBytes(6).toString("hex");
      const savedName = `${id}${ext}`;
      await fs.promises.writeFile(path.join(uploadDir, savedName), buf);

      const game = {
        id,
        ownerId: u.id,
        ownerName: u.name,
        title: String(req.body.title || fileName).slice(0, 60),
        desc: String(req.body.desc || "").slice(0, 300),
        engine,
        orientation: req.body.orientation === "portrait" ? "portrait" : "landscape",
        priceFen: Math.max(0, Math.round(Number(req.body.priceFen) || 0)),
        fileName,
        launchPath: `/api/space/games/${id}/entry`,
        savedName,
        createdAt: Date.now(),
      };
      store.games.unshift(game);
      (store.libraries[u.id] || (store.libraries[u.id] = [])).push(id);
      await save();
      res.json({ ok: true, game });
    });

    app.get("/api/space/games/:id/entry", (req, res) => {
      const game = store.games.find((g) => g.id === req.params.id);
      if (!game) return res.status(404).send("Not found");
      res.sendFile(path.join(uploadDir, game.savedName));
    });

    app.post("/api/space/games/:id/buy", async (req, res) => {
      const u = authReq(req);
      if (!u) return res.status(401).json({ error: "UNAUTHORIZED" });
      const game = store.games.find((g) => g.id === req.params.id);
      if (!game) return res.status(404).json({ error: "NOT_FOUND" });

      const lib = store.libraries[u.id] || (store.libraries[u.id] = []);
      if (!lib.includes(game.id)) {
        if ((u.balanceFen || 0) < game.priceFen) return res.status(402).json({ error: "INSUFFICIENT_BALANCE" });
        u.balanceFen -= game.priceFen;
        lib.push(game.id);
        const list = store.txs[u.id] || (store.txs[u.id] = []);
        list.unshift({ id: crypto.randomUUID(), deltaFen: -game.priceFen, label: game.title, time: Date.now() });
        await usersApi.save();
        await save();
      }
      res.json({ ok: true, balanceFen: u.balanceFen, libraryIds: lib });
    });

    app.post("/api/space/favorites/:id", async (req, res) => {
      const u = authReq(req);
      if (!u) return res.status(401).json({ error: "UNAUTHORIZED" });
      const favs = store.favorites[u.id] || (store.favorites[u.id] = []);
      const i = favs.indexOf(req.params.id);
      if (i >= 0) favs.splice(i, 1);
      else favs.push(req.params.id);
      await save();
      res.json({ ok: true, favoriteIds: favs });
    });

    app.get("/api/space/me", (req, res) => {
      const u = authReq(req);
      if (!u) return res.status(401).json({ error: "UNAUTHORIZED" });
      res.json({
        ok: true,
        user: { id: u.id, name: u.name, avatar: u.avatar, balanceFen: u.balanceFen || 0 },
        libraryIds: store.libraries[u.id] || [],
        favoriteIds: store.favorites[u.id] || [],
        txs: (store.txs[u.id] || []).slice(0, 50),
      });
    });

    app.post("/api/space/articles", async (req, res) => {
      if (!isAdmin(req)) return res.status(403).json({ error: "FORBIDDEN" });
      const article = {
        id: "a_" + crypto.randomBytes(4).toString("hex"),
        title: String(req.body.title || "").trim().slice(0, 80),
        body: String(req.body.body || "").trim().slice(0, 4000),
        createdAt: Date.now(),
      };
      if (!article.title || !article.body) return res.status(400).json({ error: "EMPTY_ARTICLE" });
      store.articles.unshift(article);
      await save();
      res.json({ ok: true, article });
    });
  }

  return { mount };
}

module.exports = { createSpace2Store };
