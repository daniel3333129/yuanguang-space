const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createSpace2Store } = require("./space2");

const app = express();
app.use(express.json({ limit: "60mb" }));
app.use(express.static(__dirname));

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "131031";
const USERS_FILE = path.join(__dirname, "accounts.json");

const accounts = fs.existsSync(USERS_FILE)
  ? JSON.parse(fs.readFileSync(USERS_FILE, "utf8"))
  : { byId: {}, byEmail: {}, tokens: {} };

let saveQueue = Promise.resolve();
const saveAccounts = () => {
  const raw = JSON.stringify(accounts, null, 2);
  saveQueue = saveQueue.then(() => fs.promises.writeFile(USERS_FILE, raw, "utf8"));
  return saveQueue;
};

const hashPass = (pass, salt = crypto.randomBytes(16).toString("hex")) =>
  `${salt}:${crypto.scryptSync(pass, salt, 64).toString("hex")}`;

const verifyPass = (pass, stored) => {
  const [salt, hex] = String(stored || "").split(":");
  if (!salt || !hex) return false;
  const a = crypto.scryptSync(pass, salt, 64);
  const b = Buffer.from(hex, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const authReq = (req) => {
  const token = String(req.headers["x-token"] || "");
  const uid = accounts.tokens[token];
  return uid ? accounts.byId[uid] || null : null;
};

app.post("/api/auth/register", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const pass = String(req.body.password || "");
  if (!email || pass.length < 6) return res.status(400).json({ error: "INVALID_INPUT" });
  if (accounts.byEmail[email]) return res.status(409).json({ error: "EXISTS" });

  const id = "YG-" + crypto.randomBytes(4).toString("hex").toUpperCase();
  const user = {
    id,
    email,
    name: String(req.body.name || email.split("@")[0]).slice(0, 24),
    avatar: String(req.body.avatar || ""),
    passHash: hashPass(pass),
    balanceFen: 0,
  };
  const token = crypto.randomBytes(24).toString("hex");
  accounts.byId[id] = user;
  accounts.byEmail[email] = id;
  accounts.tokens[token] = id;
  await saveAccounts();
  res.json({ ok: true, token, user: { id, name: user.name, avatar: user.avatar, balanceFen: 0 } });
});

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const pass = String(req.body.password || "");
  const uid = accounts.byEmail[email];
  const user = uid ? accounts.byId[uid] : null;
  if (!user || !verifyPass(pass, user.passHash)) return res.status(401).json({ error: "AUTH_FAILED" });

  if (typeof req.body.avatar === "string" && req.body.avatar.startsWith("data:image/")) {
    user.avatar = req.body.avatar;
  }
  if (typeof req.body.name === "string" && req.body.name.trim()) {
    user.name = req.body.name.trim().slice(0, 24);
  }
  const token = crypto.randomBytes(24).toString("hex");
  accounts.tokens[token] = user.id;
  await saveAccounts();
  res.json({ ok: true, token, user: { id: user.id, name: user.name, avatar: user.avatar, balanceFen: user.balanceFen || 0 } });
});

const spaceStore = createSpace2Store({ dataDir: __dirname, authReq, adminToken: ADMIN_TOKEN });
spaceStore.mount(app, { save: saveAccounts });

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`源光空间 API → http://localhost:${PORT}`));
