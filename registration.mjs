import { adminEmail } from "./demo-auth.mjs";

// A Singer's address is an unverified username. Never mark the real address
// confirmed in the shared Supabase Auth directory.
const suffix = ".indirimbo.invalid";
export const displayEmail = (email) =>
  email?.endsWith(suffix) ? email.slice(0, -suffix.length) : email;

export async function passwordLogin(auth, email, password) {
  const address = email.trim().toLowerCase();
  if (address.endsWith(suffix))
    return { error: { code: "invalid_credentials" } };
  if (address !== adminEmail) {
    const result = await auth.signInWithPassword({
      email: address + suffix,
      password,
    });
    if (result.error?.code !== "invalid_credentials") return result;
  }
  // Existing users and the global Admin retain their original credentials.
  return auth.signInWithPassword({ email: address, password });
}

export function registerSinger(admin) {
  const limits = new Map();
  return async (req, res) => {
    if (!admin)
      return res
        .status(503)
        .send(
          "Registration is unavailable. Ask the Admin to configure account creation.",
        );
    const { password } = req.body || {};
    const email = String(req.body?.email || "")
      .trim()
      .toLowerCase();
    const choir = String(req.body?.choir || "").trim();
    if (
      !choir ||
      choir.length > 100 ||
      !/^\S+@[^@\s]+\.[^@\s]+$/.test(email) ||
      email.split("@").length !== 2 ||
      email.length + suffix.length > 254 ||
      email.endsWith(".invalid") ||
      typeof password !== "string" ||
      password.length < 8
    )
      return res
        .status(400)
        .send(
          "Enter a choir, a valid email and at least 8 password characters.",
        );
    if (email === adminEmail) return res.sendStatus(409);
    const now = Date.now();
    for (const [ip, record] of limits)
      if (record.until <= now) limits.delete(ip);
    const record = limits.get(req.ip) || { count: 0, until: now + 60000 };
    limits.set(req.ip, record);
    if (++record.count > 5)
      return res
        .status(429)
        .send("Too many attempts. Please try again in a minute.");
    const { data, error } = await admin.createUser({
      email: email + suffix,
      password,
      email_confirm: true,
      user_metadata: { indirimbo_choir_name: choir },
    });
    if (["email_exists", "user_already_exists"].includes(error?.code))
      return res.sendStatus(409);
    if (error?.code === "weak_password")
      return res.status(400).send("Choose a stronger password.");
    if (error || !data?.user)
      return res
        .status(503)
        .send("Could not create your account. Please contact the Admin.");
    res.sendStatus(201);
  };
}
