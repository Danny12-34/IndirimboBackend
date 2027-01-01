import {
  registerSinger,
  passwordLogin,
  displayEmail,
} from "./registration.mjs";
import { demoAuth } from "./demo-auth.mjs";
import { preview } from "./preview.mjs";
import { activityRoutes } from "./activity.mjs";
import express from "express";

import multer from "multer";
import { createClient } from "@supabase/supabase-js";
import { extname } from "node:path";
const app = express();
const {
  SUPABASE_URL: url,
  SUPABASE_PUBLISHABLE_KEY: key,
  PORT = 3000,
} = process.env;
const demo =
  process.argv.includes("--demo") ||
  (process.env.INDIRIMBO_DEV === "1" && !url && !key);
if (demo) console.warn("Local demo only. Changes are lost on restart.");
else if (!url || !key?.startsWith("sb_publishable_")) {
  console.error(
    "Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env or use npm run demo.",
  );
  process.exit(1);
}
app.get("/api/config", (_, res) => res.json(demo ? { demo } : { url, key }));
app.use(
  "/api",
  (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  },
  express.json({ limit: "256kb" }),
);
let activityBucket;
if (demo) demoAuth(app);
else {
  const secret = process.env.SUPABASE_SECRET_KEY;
  const service = secret?.startsWith("sb_secret_")
    ? createClient(url, secret, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;
  const admin = service?.auth.admin;
  activityBucket = service?.storage.from("indirimbo-activity");
  app.locals.authAdmin = admin;
  app.post("/api/register", registerSinger(admin));
  app.post("/api/login", async (req, res) => {
    const { email, password, choir } = req.body || {};
    const fail = () => res.status(401).send("Email or password is incorrect.");
    if (![email, password].every((v) => typeof v === "string" && v.trim()))
      return fail();
    const client = createClient(url, key, {
      db: { schema: "indirimbo" },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await passwordLogin(client.auth, email, password);
    if (error || !data.session) return fail();
    const member = check(await client.rpc("my_choir").maybeSingle());
    if (
      !member ||
      (member.role !== "admin" &&
        member.name.trim().toLowerCase() !==
          String(choir || "")
            .trim()
            .toLowerCase())
    ) {
      await client.auth.signOut({ scope: "local" });
      if (!member)
        return res
          .status(403)
          .send("No Indirimbo membership found. Contact the Admin.");
      return res.status(401).json({ field: "choir" });
    }
    const { access_token, refresh_token } = data.session;
    res.json({ access_token, refresh_token });
  });
}
app.use("/api", async (req, res, next) => {
  if (!demo) {
    const token = req.headers.authorization?.split(" ")[1];
    if (!token) return res.sendStatus(401);
    req.db = createClient(url, key, {
      db: { schema: "indirimbo" },
      global: { headers: { Authorization: "Bearer " + token } },
      auth: { persistSession: false },
    });
    const {
      data: { user },
    } = await req.db.auth.getUser(token);
    if (!user) return res.sendStatus(401);

    req.userId = user.id;
    req.member = check(await req.db.rpc("my_choir").maybeSingle());
    req.bucket = req.db.storage.from("indirimbo-songs");
  }
  req.globalAdmin = req.member?.role === "admin";
  req.admin = req.globalAdmin || req.member?.role === "choir_admin";
  if (!req.member || req.member.role === "inactive") {
    if (req.method === "GET" && req.path === "/songs")
      return res.json({
        choir: null,
        pending: !!req.member,
        rows: [],
        admin: false,
      });
    return res.sendStatus(403);
  }
  if (req.globalAdmin) {
    req.choirs ??= check(
      await req.db.from("choirs").select("id,name").order("name"),
    );
    const requested = req.get("X-Choir-Id");
    req.choir = requested
      ? req.choirs.find((c) => c.id === requested)
      : req.choirs[0];
    if (requested && !req.choir) return res.sendStatus(404);
    if (!req.choir && !["/songs", "/choirs"].includes(req.path))
      return res.sendStatus(404);
    if (!req.choir && req.path === "/songs" && req.method !== "GET")
      return res.sendStatus(400);
  } else {
    req.choir = req.member;
    if (req.admin) {
      req.choirs = [req.member];
      const requested = req.get("X-Choir-Id");
      if (requested && requested !== req.member.id && req.method !== "GET")
        return res.sendStatus(403);
    }
  }
  req.object = (name) => req.choir.id + "/" + name;
  if (req.method !== "GET" && !req.admin && !(req.method === "POST" && req.path === "/activity")) return res.sendStatus(403);
  next();
});
activityRoutes(app, activityBucket, demo);
function check({ data, error }) {
  if (error) throw error;
  return data;
}
app.get("/api/songs", async (req, res) => {
  const rows = !req.choir
    ? []
    : demo
      ? req.choir.songs
      : check(
          await req.db
            .from("songs")
            .select("*")
            .eq("choir_id", req.choir.id)
            .order("created_at", { ascending: false }),
        );
  const { id, name } = req.choir || { id: null, name: "All choirs" };
  const accounts = req.admin
    ? demo
      ? req.accounts.map(
          ({ id, email, display_name, active, choir, role }) => ({
            role,
            id,
            email,
            display_name,
            active,
            choir_id: choir.id,
          }),
        )
      : check(await req.db.rpc("singer_accounts")).map((a) => ({
          ...a,
          email: displayEmail(a.email),
        }))
    : [];
  res.json({
    choir: {
      id,
      name,
      accounts,
      globalAdmin: req.globalAdmin,
      choices: req.choirs?.map(({ id, name }) => ({ id, name })),
      display_name: req.member.display_name,
    },
    admin: req.admin,
    rows,
  });
});
app.post("/api/choirs", async (req, res) => {
  if (!req.globalAdmin) return res.sendStatus(403);
  const name = String(req.body?.name || "").trim();
  if (!name || name.length > 100) return res.sendStatus(400);
  if (
    req.choirs.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())
  )
    return res.status(409).send("This choir already exists.");
  const { id } = demo
    ? req.createChoir(name)
    : check(await req.db.from("choirs").insert({ name }).select("id").single());
  res.json({ id });
});
app.delete("/api/accounts/:id", async (req, res) => {
  if (!req.globalAdmin || req.params.id === req.userId)
    return res.sendStatus(403);
  const accounts = demo ? req.accounts : check(await req.db.rpc("singer_accounts"));
  const account = accounts.find((a) => a.id === req.params.id);
  if (!account) return res.sendStatus(404);
  if (demo) req.deleteAccount(account);
  else {
    const admin = app.locals.authAdmin;
    if (!admin) return res.status(503).send("Account deletion is not configured.");
    check(await admin.deleteUser(account.id));
  }
  res.sendStatus(204);
});
app.patch("/api/accounts/:id", async (req, res) => {
  const { display_name, active, choir_id, role } = req.body || {};
  if (role !== undefined && !req.globalAdmin) return res.sendStatus(403);
  if (role !== undefined && !["singer", "choir_admin"].includes(role))
    return res.sendStatus(400);
  const conflict = () => res.status(409).send(
    "This choir already has a Choir Admin. Change their role to Singer first.",
  );
  if (!req.globalAdmin && choir_id !== req.member.id)
    return res.sendStatus(403);
  const choir = req.choirs.find((c) => c.id === choir_id);
  if (
    !choir ||
    typeof active !== "boolean" ||
    typeof display_name !== "string" ||
    display_name.length > 100
  )
    return res.sendStatus(400);
  if (demo) {
    const account = req.accounts.find((a) => a.id === req.params.id);
    if (!account) return res.sendStatus(404);
    if (account.role === "choir_admin" && account.choir !== choir)
      return res.sendStatus(400);
    if (role === "choir_admin" && req.accounts.some(
      (a) => a !== account && a.choir === choir && a.role === "choir_admin",
    )) return conflict();
    if (role === "choir_admin") choir.adminAssigned = true;
    Object.assign(account, {
      role: role ?? account.role,
      display_name: display_name.trim(),
      active,
      choir,
    });
  } else {
    const result = await req.db.rpc(
      role === undefined ? "edit_singer" : "edit_member_role",
      {
        account_id: req.params.id,
        new_name: display_name,
        new_active: active,
        new_choir: choir_id,
        ...(role !== undefined && { new_role: role }),
      },
    );
    if (result.error?.code === "23505") return conflict();
    if (!check(result)) return res.sendStatus(404);
  }
  res.sendStatus(204);
});
const isDocument = (name) => /^[a-f0-9-]+\.(pdf|docx?)$/.test(name);
const previewName = (name) => name.replace(/\.\w+$/, ".json");
async function savePreview(req, name, buffer) {
  const data = Buffer.from(JSON.stringify(await preview(name, buffer)));
  if (data.length > 25 * 1024 ** 2) throw Error("Preview too large");
  const path = previewName(name);
  if (demo)
    req.choir.files.set(path, { type: "application/json", buffer: data });
  else
    check(
      await req.bucket.upload(req.object(path), data, {
        contentType: "application/json",
        upsert: true,
      }),
    );
  return data;
}
app.get("/api/preview/:name", async (req, res) => {
  const name = req.params.name;
  if (!isDocument(name)) return res.sendStatus(404);
  const path = previewName(name);
  let data;
  if (demo) data = req.choir.files.get(path)?.buffer;
  else {
    const result = await req.bucket.download(req.object(path));
    if (result.data) data = Buffer.from(await result.data.arrayBuffer());
    // Backfill older documents with the admin's own credentials.
    else if (req.admin) {
      const original = check(await req.bucket.download(req.object(name)));
      data = await savePreview(
        req,
        name,
        Buffer.from(await original.arrayBuffer()),
      );
    }
  }
  if (!data) return res.sendStatus(404);
  res
    .set("Cache-Control", "private, no-store")
    .type("application/json")
    .send(data);
});
app.get("/api/files/:name", async (req, res) => {
  const name = req.params.name;
  if (!/^[a-f0-9-]+\.\w+$/.test(name)) return res.sendStatus(404);
  if (!req.admin && !/\.(mp3|wav|ogg|m4a)$/.test(name))
    return res.sendStatus(403);
  if (!demo) {
    const { data, error } = await req.bucket.download(req.object(name));
    if (error) return res.sendStatus(404);
    return res
      .set("X-Content-Type-Options", "nosniff")
      .type(data.type || "application/octet-stream")
      .send(Buffer.from(await data.arrayBuffer()));
  }
  const file = req.choir.files.get(name);
  if (!file) return res.sendStatus(404);
  res
    .set("X-Content-Type-Options", "nosniff")
    .type(file.type)
    .send(file.buffer);
});
const types = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
};
async function remove(req, names) {
  if (!names.length) return;
  if (demo) names.forEach((n) => req.choir.files.delete(n));
  else check(await req.bucket.remove(names.map(req.object)));
}
// Production clients upload to private Storage using their own session.
// The same UUID binds each attachment to one song, even on retries.
app.post("/api/songs/publish", async (req, res) => {
  if (demo || !req.is("application/json")) return res.sendStatus(415);
  const { id, document, audio } = req.body;
  const [title, artist, lyrics] = ["title", "artist", "lyrics"].map((key) =>
    typeof req.body[key] === "string" ? req.body[key].trim() : "",
  );
  if (typeof id !== "string" ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
      !title || (!lyrics && !document && !audio))
    return res.status(422).send("Enter a title and add lyrics or a file.");

  const row = { id, choir_id: req.choir.id, title, artist, lyrics };
  for (const [field, name] of Object.entries({ document, audio })) {
    if (name == null) continue;
    const ext = typeof name === "string" && name.slice(id.length + 1);
    if (!Object.hasOwn(types, ext) || name !== id + "." + ext ||
        types[ext].startsWith("audio/") !== (field === "audio"))
      return res.status(422).send("Unsupported attachment.");
    const info = check(await req.bucket.info(req.object(name)));
    const size = info.size ?? info.metadata?.size;
    const mime = info.contentType ?? info.metadata?.mimetype;
    if (!Number.isInteger(size) || size <= 0 || size > 25 * 1024 ** 2 ||
        mime !== types[ext])
      return res.status(422).send("Check file type and the 25 MB file limit.");
    row[field] = name;
  }
  if (document) {
    const original = check(await req.bucket.download(req.object(document)));
    try {
      await savePreview(req, document, Buffer.from(await original.arrayBuffer()));
    } catch {
      return res.status(422).send("Could not preview document. Use a readable Word file or an unlocked PDF with a preview under 25 MB.");
    }
  }
  check(await req.db.from("songs").insert(row));
  res.json({ id });
});

app.post(
  "/api/songs",
  multer({ limits: { fileSize: 25 * 1024 ** 2, fields: 3, files: 2 } }).fields(
    ["document", "audio"].map((name) => ({ name, maxCount: 1 })),
  ),
  async (req, res) => {
    const [title, artist, lyrics] = ["title", "artist", "lyrics"].map((k) =>
      String(req.body[k] || "").trim(),
    );
    if (!title || (!lyrics && !Object.keys(req.files || {}).length))
      return res.status(400).send("Enter a title and add lyrics or a file.");
    const row = {
        choir_id: req.choir.id,
        title,
        artist,
        lyrics,
        id: crypto.randomUUID(),
      },
      saved = [];
    try {
      for (const [field, [file]] of Object.entries(req.files || {})) {
        const ext = extname(file.originalname).slice(1).toLowerCase(),
          type = types[ext];
        if (
          typeof type !== "string" ||
          type.startsWith("audio/") !== (field === "audio")
        )
          throw Error("Unsupported file format");
        const path = crypto.randomUUID() + "." + ext;
        if (demo) req.choir.files.set(path, { type, buffer: file.buffer });
        else
          check(
            await req.bucket.upload(req.object(path), file.buffer, {
              contentType: type,
            }),
          );
        saved.push(path);
        if (field === "document") {
          try {
            await savePreview(req, path, file.buffer);
          } catch (err) {
            console.error(err.message);
            throw new Error(
              "Could not preview document. Use a readable Word file or an unlocked PDF with a preview under 25 MB.",
            );
          }
          saved.push(previewName(path));
        }
        row[field] = path;
      }
      if (demo) req.choir.songs.unshift(row);
      else {
        const savedSong = check(
          await req.db.from("songs").insert(row).select().single(),
        );
        return res.json(savedSong);
      }
      res.json(row);
    } catch (e) {
      await remove(req, saved);
      throw e;
    }
  },
);
app.delete("/api/songs/:id", async (req, res) => {
  const id = req.params.id;
  const row = demo
    ? req.choir.songs.find((s) => s.id === id)
    : check(
        await req.db
          .from("songs")
          .delete()
          .eq("choir_id", req.choir.id)
          .eq("id", id)
          .select()
          .maybeSingle(),
      );
  if (!row) return res.sendStatus(404);
  if (demo) req.choir.songs.splice(req.choir.songs.indexOf(row), 1);
  await remove(
    req,
    [row.audio, row.document, row.document && previewName(row.document)].filter(
      Boolean,
    ),
  );
  res.json({});
});
app.use((err, req, res, next) => {
  console.error(err.message);
  res
    .status(400)
    .send(
      err instanceof multer.MulterError ||
        err.message.startsWith("Could not preview document.")
        ? err.message
        : "Could not complete request. Check file formats and server configuration.",
    );
});
app.get("/", (_req, res) => res.json({ service: "Indirimbo API" }));
app.listen(PORT, demo ? "127.0.0.1" : "0.0.0.0", () =>
  console.log("http://127.0.0.1:" + PORT),
);
