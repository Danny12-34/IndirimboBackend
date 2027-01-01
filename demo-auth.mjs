import { belongsToChoir } from "./choir-access.mjs";
import { scrypt, timingSafeEqual, randomUUID } from "node:crypto";
import { promisify } from "node:util";
const derive = promisify(scrypt);
export const adminEmail = process.env.INDIRIMBO_ADMIN_EMAIL?.trim().toLowerCase() || "admin@example.com";

function singerLibrary(choir) {
  const songs = choir.songs.filter((song) => belongsToChoir(song, choir));
  const files = new Map();
  for (const song of songs) {
    for (const name of [
      song.audio,
      song.document?.replace(/\.\w+$/, ".json"),
    ]) {
      if (name && choir.files.has(name)) files.set(name, choir.files.get(name));
    }
  }
  return { id: choir.id, name: choir.name, songs, files };
}

// Local sessions hold references to accounts, so edits apply on the next request.
export function demoAuth(app) {
  const users = new Map(),
    sessions = new Map(),
    choirs = new Map();
  const [salt, hex] = (process.env.DEMO_ADMIN_HASH || "").split(":");
  if (salt && /^[0-9a-f]{128}$/.test(hex || "")) {
    users.set(adminEmail, {
      id: randomUUID(),
      email: adminEmail,
      salt,
      hash: Buffer.from(hex, "hex"),
      global: true,
    });
  }
  function create(name) {
    const key = name.toLowerCase();
    if (!choirs.has(key))
      choirs.set(key, { id: randomUUID(), name, songs: [], files: new Map() });
    return choirs.get(key);
  }
  app.post("/api/demo/:action", async (req, res) => {
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const name = String(req.body?.choir || "").trim();
    const password = req.body?.password;
    if ((!name && email !== adminEmail) || name.length > 100)
      return res.status(400).send("Enter your choir name.");
    if (!email || typeof password !== "string" || password.length < 8)
      return res
        .status(400)
        .send("Enter an email and at least 8 password characters.");
    let user = users.get(email);
    const salt = user?.salt || randomUUID();
    const hash = await derive(password, salt, 64);
    if (req.params.action === "register") {
      if (email === adminEmail || users.has(email))
        return res
          .status(409)
          .json({ field: "email", code: "email_unavailable" });
      const choir = create(name);
      const first = !choir.adminAssigned;
      choir.adminAssigned = true;
      user = {
        id: randomUUID(),
        email,
        salt,
        hash,
        choir,
        role: first ? "choir_admin" : "singer",
        display_name: "",
        active: first,
      };
      users.set(email, user);
    } else if (
      req.params.action !== "login" ||
      !user ||
      !timingSafeEqual(hash, user.hash)
    ) {
      return res.status(401).send("Email or password is incorrect.");
    } else if (
      !user.global &&
      user.choir.name.toLowerCase() !== name.toLowerCase()
    ) {
      return res.status(401).json({ field: "choir" });
    }
    const token = randomUUID();
    sessions.set(token, user);
    res.json({ token, id: user.id, email });
  });
  app.use("/api", (req, res, next) => {
    const token = req.headers.authorization?.split(" ")[1];
    const user = sessions.get(token);
    if (!user) return res.sendStatus(401);
    if (req.path === "/logout" && req.method === "POST") {
      sessions.delete(token);
      return res.sendStatus(204);
    }
    req.userId = user.id;
    req.member = user.global
      ? { role: "admin" }
      : {
          ...(user.active && user.role === "choir_admin"
            ? user.choir
            : singerLibrary(user.choir)),
          role: user.active ? user.role : "inactive",
          display_name: user.display_name,
        };
    if (req.member.role === "choir_admin") {
      req.accounts = [...users.values()].filter(
        (u) => u.choir?.id === user.choir.id && u !== user && !u.global,
      );
    }
    if (user.global) {
      req.choirs = [...choirs.values()].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      req.accounts = [...users.values()].filter((u) => !u.global);
      req.createChoir = create;
    }
    if (req.accounts) {
      req.deleteAccount = (account) => {
        users.delete(account.email);
        for (const [key, owner] of sessions) {
          if (owner === account) sessions.delete(key);
        }
      };
    }
    next();
  });
}
