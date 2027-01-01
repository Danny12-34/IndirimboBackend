import {
  registerSinger,
  displayEmail,
  passwordLogin,
} from "./registration.mjs";
import { adminEmail } from "./demo-auth.mjs";
import { scryptSync } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
// Test the production registration path without contacting an Auth service.
{
  const req = {
    body: {
      email: "SINGER@example.com",
      choir: "Harmony",
      password: "example-only",
    },
  };
  const res = {
    status(n) {
      this.code = n;
      return this;
    },
    send() {},
    sendStatus(n) {
      this.code = n;
    },
  };
  await registerSinger(null)(req, res);
  assert.equal(res.code, 503);
  let created;
  const handler = registerSinger({
    createUser: async (params) => {
      created = params;
      return { data: { user: { id: "test" } } };
    },
  });
  await handler(req, res);
  assert.equal(res.code, 201);
  assert.equal(created.email_confirm, true);
  assert.equal(created.email, "singer@example.com.indirimbo.invalid");
  assert.equal(displayEmail(created.email), "singer@example.com");
  assert.deepEqual(created.user_metadata, { indirimbo_choir_name: "Harmony" });
  const calls = [];
  const auth = {
    signInWithPassword: async ({ email }) => {
      calls.push(email);
      return { data: {} };
    },
  };
  await passwordLogin(auth, req.body.email, req.body.password);
  await passwordLogin(auth, adminEmail, req.body.password);
  assert.deepEqual(calls, [created.email, adminEmail]);
  await handler({ body: { ...req.body, email: adminEmail } }, res);
  assert.equal(res.code, 409);
}
const server = spawn(process.execPath, ["server.mjs", "--demo"], {
  env: {
    ...process.env,
    PORT: "31999",
    DEMO_ADMIN_HASH:
      "test:" + scryptSync("test-only", "test", 64).toString("hex"),
  },
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(() => {
      throw Error("Startup failed");
    }),
  ]);
  const request = (path, fields, token) =>
    fetch("http://127.0.0.1:31999/api/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(fields),
    });
  async function account(email, mode = "register", choir = "Choir A") {
    const res = await request("demo/" + mode, {
      email,
      password: "test-only",
      choir,
      role: "admin",
    });
    assert.equal(res.status, 200);
    return (await res.json()).token;
  }
  const adminToken = await account(adminEmail, "login", ""),
    founder = await account("first@example.com", "register", "Choir A"),
    secondFounder = await account("second@example.com", "register", "Choir B"),
    singerToken = await account("singer@example.com"),
    other = await account("other@example.com", "register", "Choir B");
  const api = (path, method = "GET", admin = false, body) =>
    fetch("http://127.0.0.1:31999/api/" + path, {
      method,
      headers: {
        Authorization:
          "Bearer " +
          (typeof admin === "string"
            ? admin
            : admin
              ? adminToken
              : singerToken),
      },
      body,
    });
  assert.equal((await api("songs", "GET", "demo-admin")).status, 401);
  assert.equal((await api("files/abc.wav")).status, 403);

  assert.equal(
    (
      await request("demo/login", {
        email: "singer@example.com",
        password: "test-only",
        choir: "Choir B",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request("demo/login", {
        email: "singer@example.com",
        password: "test-only",
      })
    ).status,
    400,
  );
  const duplicate = await request("demo/register", {
    email: "SINGER@example.com",
    password: "another-password",
    choir: "Choir B",
  });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), {
    field: "email",
    code: "email_unavailable",
  });
  const first = await (await api("songs", "GET", true)).json();
  assert.equal(first.admin, true);
  assert.equal(first.choir.accounts.length, 4);
  const local = await (await api("songs", "GET", founder)).json();
  assert.equal(local.admin, true);
  assert.equal(local.choir.globalAdmin, false);
  assert.equal(local.choir.choices.length, 1);
  assert.deepEqual(
    local.choir.accounts.map((a) => a.email),
    ["singer@example.com"],
  );
  assert.equal((await api("choirs", "POST", founder)).status, 403);
  assert.equal((await api("songs", "GET", secondFounder)).status, 200);
  assert.equal((await (await api("songs")).json()).pending, true);
  const edit = (account, active, token = adminToken, role) =>
    api(
      "accounts/" + account.id,
      "PATCH",
      token,
      new Blob(
        [
          JSON.stringify({
            display_name: "Singer",
            active,
            choir_id: account.choir_id,
            role,
          }),
        ],
        { type: "application/json" },
      ),
    );
  const singer = first.choir.accounts.find(
    (a) => a.email === "singer@example.com",
  );
  const leader = first.choir.accounts.find(
    (a) => a.choir_id === singer.choir_id && a.role === "choir_admin",
  );
  assert.equal((await edit(singer, true, secondFounder, "choir_admin")).status, 403);
  assert.equal((await edit(singer, true, adminToken, "admin")).status, 400);
  assert.equal((await edit(singer, true, founder, "choir_admin")).status, 204);
  assert.equal((await (await api("songs", "GET", founder)).json()).admin, true);
  assert.equal((await (await api("songs")).json()).admin, true);
  assert.equal((await edit(leader, true, founder, "singer")).status, 403);
  assert.equal((await edit(singer, false, founder, "singer")).status, 204);
  assert.equal((await edit(leader, true, adminToken, "singer")).status, 204);
  assert.equal((await (await api("songs", "GET", founder)).json()).admin, false);
  assert.equal((await edit(singer, true, adminToken, "choir_admin")).status, 204);
  assert.equal((await (await api("songs")).json()).admin, true);
  assert.equal((await edit(singer, false, adminToken, "singer")).status, 204);
  assert.equal((await edit(leader, true, adminToken, "choir_admin")).status, 204);
  assert.equal((await edit(singer, true, other)).status, 403);
  assert.equal((await edit(singer, true, secondFounder)).status, 403);
  assert.equal((await edit(singer, true, founder)).status, 204);
  assert.equal(
    (
      await edit(
        first.choir.accounts.find((a) => a.email === "other@example.com"),
        true,
        secondFounder,
      )
    ).status,
    204,
  );
  assert.equal((await edit(singer, false, other)).status, 403);
  assert.equal(
    (
      await request("demo/register", {
        email: adminEmail,
        choir: "X",
        password: "password",
      })
    ).status,
    409,
  );
  const member = await (
    await api(
      "songs",
      "GET",
      await account("singer@example.com", "login", "CHOIR A"),
    )
  ).json();
  assert.equal(member.admin, false);
  assert.equal(member.choir.id, first.choir.id);
  assert.deepEqual(member.choir.accounts, []);
  assert.equal((await api("songs", "POST")).status, 403);
  const body = new FormData();
  body.append("title", "Test");
  body.append("lyrics", "Verse");
  const pdf =
    "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >> endobj\ntrailer << /Root 1 0 R /Size 4 >>\n%%EOF";
  body.append("audio", new Blob(["sample"]), "track.wav");
  body.append("document", new Blob([pdf]), "test.pdf");
  const res = await api("songs", "POST", founder, body);
  assert.equal(res.status, 200);
  const song = await res.json();
  assert.equal((await request("activity", { elapsed: 0 }, singerToken)).status, 204);
  assert.equal((await request("activity", { elapsed: 30001 }, singerToken)).status, 400);
  assert.equal((await request("activity", { elapsed: 500, song: song.id }, singerToken)).status, 204);
  const report = "activity/" + singer.id;
  assert.equal((await api(report)).status, 403);
  assert.equal((await api(report, "GET", secondFounder)).status, 404);
  const activity = await (await api(report, "GET", founder)).json();
  assert.equal(activity.songs[0].title, "Test");
  assert.equal(activity.total, activity.songs[0].time);
  assert.equal((await api("activity")).status, 403);
  const summary = { last: activity.last, visit: activity.visit, total: activity.total };
  assert.deepEqual(await (await api("activity", "GET", founder)).json(), {
    [singer.id]: summary,
  });
  const otherTimes = await (await api("activity", "GET", secondFounder)).json();
  assert.equal(otherTimes[singer.id], undefined);
  const allTimes = await (await api("activity", "GET", true)).json();
  assert.deepEqual(allTimes[singer.id], summary);
  assert.equal(allTimes[leader.id], undefined);
  assert.ok(Object.values(allTimes).includes(null));
  assert.equal((await api(report, "GET", true)).status, 200);
  assert.equal(
    (await api("files/" + song.document, "GET", founder)).status,
    200,
  );
  assert.equal(
    (await api("files/" + song.document, "GET", secondFounder)).status,
    404,
  );
  assert.equal(
    (await api("songs/" + song.id, "DELETE", secondFounder)).status,
    404,
  );
  // Old uploads could carry another choir's name inside the selected library.
  body.set("artist", "Choir B");
  const conflict = await (await api("songs", "POST", true, body)).json();
  assert.ok(conflict.id);
  for (const token of [singerToken, other]) {
    const data = await (await api("songs", "GET", token)).json();
    assert.equal(
      data.rows.some((r) => r.id === conflict.id),
      false,
    );
    assert.equal(
      (await api("files/" + conflict.audio, "GET", token)).status,
      404,
    );
    assert.equal(
      (await api("preview/" + conflict.document, "GET", token)).status,
      404,
    );
  }
  assert.equal((await api("files/" + conflict.audio, "GET", true)).status, 200);
  assert.equal((await api("songs/" + conflict.id, "DELETE", true)).status, 200);
  assert.equal(
    (await (await api("songs", "GET", other)).json()).rows.some(
      (r) => r.id === song.id,
    ),
    false,
  );
  for (const path of [
    "files/" + song.audio,
    "files/" + song.document,
    "preview/" + song.document,
  ]) {
    assert.equal(
      (await api(path, "GET", other)).status,
      path === "files/" + song.document ? 403 : 404,
    );
  }
  assert.equal((await api("songs/" + song.id, "DELETE", other)).status, 403);
  assert.equal((await api("files/" + song.audio)).status, 200);
  assert.equal((await edit(singer, false)).status, 204);
  assert.equal((await api("files/" + song.audio)).status, 403);
  assert.equal((await api("preview/" + song.document)).status, 403);
  assert.deepEqual((await (await api("songs")).json()).rows, []);
  assert.equal((await edit(singer, true)).status, 204);
  assert.equal((await api("logout", "POST", other)).status, 204);
  assert.equal((await api("songs", "GET", other)).status, 401);
  assert.equal((await (await api("songs")).json()).rows[0].id, song.id);
  assert.equal((await api("songs/" + song.id, "DELETE")).status, 403);
  assert.equal((await api("files/" + song.document)).status, 403);
  assert.equal(
    await (await api("files/" + song.document, "GET", true)).text(),
    pdf,
  );
  const preview = await (await api("preview/" + song.document)).json();
  assert.match(preview.pages[0], /^data:image\/jpeg/);

  assert.equal((await api("songs/" + song.id, "DELETE", true)).status, 200);
  assert.equal((await api("preview/" + song.document)).status, 404);
  const path = "accounts/" + singer.id;
  assert.equal((await api(path, "DELETE", secondFounder)).status, 404);
  assert.equal((await api(path, "DELETE")).status, 403);
  assert.equal((await api(path, "DELETE", founder)).status, 204);
  assert.equal((await api("songs")).status, 401);
  assert.equal((await api(path, "DELETE", true)).status, 404);
  assert.equal((await (await api("songs", "GET", true)).json()).choir.accounts.length, 3);
  console.log("Demo access and file tests passed");
} finally {
  server.kill();
}
