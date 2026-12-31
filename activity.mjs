const demoRecords = new Map();

async function read(bucket, path) {
  if (!bucket) return demoRecords.get(path);
  const { data, error } = await bucket.download(path, {
    cacheNonce: crypto.randomUUID(),
  });
  if (String(error?.statusCode) === "404") return null;
  if (error) throw error;
  return JSON.parse(await data.text());
}

export function advance(previous, now, elapsed, song) {
  const record = previous || { last: now, visit: 0, total: 0, songs: {} };
  const gap = Math.max(0, now - record.last);
  if (gap > 90000) record.visit = 0;
  // Clamp overlapping tabs and suspended browsers to observed wall time.
  const delta = Math.min(elapsed, gap, 30000);
  record.last = Math.max(record.last, now);
  record.visit += delta;
  record.total += delta;
  if (song && delta) record.songs[song] = (record.songs[song] || 0) + delta;
  return record;
}

export function activityRoutes(app, bucket, demo) {
  app.post("/api/activity", async (req, res) => {
    if (req.member.role !== "singer") return res.sendStatus(403);
    if (!demo && !bucket) return res.sendStatus(503);
    const { elapsed, song } = req.body || {};
    if (!Number.isInteger(elapsed) || elapsed < 0 || elapsed > 30000)
      return res.sendStatus(400);
    if (song != null) {
      if (typeof song !== "string" || !/^[a-f0-9-]{36}$/.test(song))
        return res.sendStatus(400);
      const visible = demo
        ? req.choir.songs.some((s) => s.id === song)
        : (
            await req.db
              .from("songs")
              .select("id")
              .eq("choir_id", req.choir.id)
              .eq("id", song)
              .maybeSingle()
          ).data;
      if (!visible) return res.sendStatus(404);
    }
    const path = req.choir.id + "/" + req.userId + ".json";
    const record = advance(await read(bucket, path), Date.now(), elapsed, song);
    if (demo) demoRecords.set(path, record);
    else {
      const { error } = await bucket.upload(
        path,
        Buffer.from(JSON.stringify(record)),
        {
          contentType: "application/json",
          cacheControl: "0",
          upsert: true,
        },
      );
      if (error) throw error;
    }
    res.sendStatus(204);
  });

  app.get("/api/activity/:id", async (req, res) => {
    if (!req.admin) return res.sendStatus(403);
    if (!demo && !bucket) return res.sendStatus(503);
    // Derive the target choir from the same permission-filtered directory as the dashboard.
    const accounts = demo
      ? req.accounts
      : (await req.db.rpc("singer_accounts")).data;
    const person = accounts?.find(
      (a) => a.id === req.params.id && a.role === "singer",
    );
    if (!person) return res.sendStatus(404);
    const choir = demo ? person.choir.id : person.choir_id;
    const record = await read(bucket, choir + "/" + person.id + ".json");
    if (!record) return res.json(null);
    const rows = demo
      ? person.choir.songs
      : (
          await req.db
            .from("songs")
            .select("id,title")
            .eq("choir_id", choir)
            .throwOnError()
        ).data;
    const songs = rows
      .filter((s) => record.songs[s.id])
      .map((s) => ({ id: s.id, title: s.title, time: record.songs[s.id] }))
      .sort((a, b) => b.time - a.time);
    res.json({ ...record, songs });
  });
}
