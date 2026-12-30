# Indirimbo Backend

Node.js 24 and Express API for private choir libraries. Supabase provides Auth, PostgreSQL and private file storage. The frontend runs separately and should proxy `/api` to this server.

## Local demo

```sh
npm ci
npm test
npm run demo
```

The demo listens on localhost port 3000 and stores temporary accounts and files in memory. Tests run on port 31999. The first registration for a choir gets Choir Admin access. Subsequent Singers require approval.

## Supabase setup

1. Copy `.env.example` to `.env`. Set the Supabase project URL, publishable key, server-only secret key and `INDIRIMBO_ADMIN_EMAIL`. Keep the secret key out of browser code and Git. Registration is unavailable without it.
2. For a new deployment, replace every `admin@example.com` placeholder in **local copies** of `schema.sql` and `provision-admin.sql` with the same lowercase Admin email. Keep personal settings out of commits.
3. Run the customized schema in the Supabase SQL Editor and expose the `indirimbo` schema in Data API settings. The private bucket is `indirimbo-songs`. For existing deployments, review the migration first. It promotes the earliest current Auth account in each unassigned choir to active Choir Admin.
4. Verify ownership of the intended Global Admin account in Supabase Auth before running the customized provisioning script. For a project that is already provisioned, retain its existing SQL configuration.
5. Run `npm start` and check `GET /`. Use HTTPS and request limits in production. The API buffers uploads in memory and limits each file to 25 MiB.

## Access

The Global Admin can switch choirs. Choir Admins manage only their choir's members and songs. Singers can access their assigned choir after activation. Registration uses an internal non-deliverable login alias without email verification. Verify membership independently before approval. Arrange for the intended leader to register first, including for pre-created choirs.

`seed-samples.sql` is optional and intended for test databases only.
