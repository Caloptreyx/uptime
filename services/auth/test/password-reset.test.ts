import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import {
  RESET_LIMITS,
  RESET_REQUEST_RESPONSE,
  RESET_TOKEN_TTL_SECONDS,
  addressKey,
  clientIp,
  memoryLimitCounter,
  passwordResetGuard,
  passwordResetOptions,
} from "../src/password-reset.js";

const BASE = "http://localhost:4100";
const PASSWORD = "correct horse battery";

/** A Better Auth instance with the production reset options, on an in-memory database. */
function setup() {
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const mails: { to: string; url: string }[] = [];
  const resets: string[] = [];
  const auth = betterAuth({
    baseURL: BASE,
    secret: "test-secret-test-secret-test-secret-0123",
    database: memoryAdapter(db),
    trustedOrigins: [BASE],
    rateLimit: { enabled: false },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      ...passwordResetOptions({
        sendResetLink: (to, url) => {
          mails.push({ to, url });
        },
        afterReset: async (user) => {
          resets.push(user.id);
        },
      }),
    },
    hooks: { before: passwordResetGuard(memoryLimitCounter()) },
  });

  const call = (path: string, init: { body?: unknown; ip?: string; cookie?: string; method?: string } = {}) =>
    auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: {
          "content-type": "application/json",
          origin: BASE,
          "x-forwarded-for": init.ip ?? "203.0.113.7",
          ...(init.cookie ? { cookie: init.cookie } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "manual",
      }),
    );

  const signUp = async (email: string) => {
    const res = await call("/sign-up/email", { body: { email, password: PASSWORD, name: "T" } });
    assert.equal(res.status, 200, await res.clone().text());
    return cookieFrom(res);
  };

  const session = async (cookie: string) => {
    const res = await call("/get-session", { cookie });
    return (await res.json()) as { user?: { id: string } } | null;
  };

  const requestReset = (email: string, ip?: string) =>
    call("/request-password-reset", { body: { email, redirectTo: "/reset-password" }, ip });

  const tokenOf = (url: string) => new URL(url).pathname.split("/").pop() ?? "";

  return { db, mails, resets, call, signUp, session, requestReset, tokenOf };
}

function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

describe("password reset", () => {
  it("answers known and unknown addresses identically and mails only the known one", async () => {
    const t = setup();
    await t.signUp("known@example.com");

    const known = await t.requestReset("Known@Example.com");
    const unknown = await t.requestReset("nobody@example.com");
    assert.equal(known.status, 200);
    assert.equal(unknown.status, 200);
    const knownBody = await known.json();
    assert.deepEqual(knownBody, await unknown.json());
    assert.deepEqual(knownBody, RESET_REQUEST_RESPONSE);
    assert.deepEqual(
      t.mails.map((m) => m.to),
      ["known@example.com"],
    );
  });

  it("resets once with an expiring token and signs every session out", async () => {
    const t = setup();
    const cookie = await t.signUp("owner@example.com");
    assert.ok((await t.session(cookie))?.user, "signed in after sign-up");

    await t.requestReset("owner@example.com");
    const token = t.tokenOf(t.mails[0].url);
    const tokenRow = t.db.verification.find((v) => v.identifier === `reset-password:${token}`);
    assert.ok(tokenRow, "token stored");
    const ttl = (tokenRow.expiresAt as Date).getTime() - Date.now();
    assert.ok(ttl > 0 && ttl <= RESET_TOKEN_TTL_SECONDS * 1000, `ttl ${ttl}`);

    // The emailed link checks the token and hands it to the dashboard's reset page.
    const link = await t.call(`/reset-password/${token}?callbackURL=%2Freset-password`);
    assert.equal(link.status, 302);
    assert.equal(link.headers.get("location"), `${BASE}/reset-password?token=${token}`);

    const reset = await t.call("/reset-password", {
      body: { token, newPassword: "a brand new password" },
    });
    assert.equal(reset.status, 200, await reset.clone().text());
    assert.equal(await t.session(cookie), null, "old session revoked");
    assert.equal(t.resets.length, 1);

    const reuse = await t.call("/reset-password", {
      body: { token, newPassword: "yet another password" },
    });
    assert.equal(reuse.status, 400);
    assert.equal((await reuse.json()).code, "INVALID_TOKEN");

    const oldPassword = await t.call("/sign-in/email", {
      body: { email: "owner@example.com", password: PASSWORD },
    });
    assert.equal(oldPassword.status, 401);
    const newPassword = await t.call("/sign-in/email", {
      body: { email: "owner@example.com", password: "a brand new password" },
    });
    assert.equal(newPassword.status, 200);
  });

  it("refuses an expired token", async () => {
    const t = setup();
    await t.signUp("late@example.com");
    await t.requestReset("late@example.com");
    const token = t.tokenOf(t.mails[0].url);
    const row = t.db.verification.find((v) => v.identifier === `reset-password:${token}`);
    assert.ok(row);
    row.expiresAt = new Date(Date.now() - 1000);

    const reset = await t.call("/reset-password", {
      body: { token, newPassword: "a brand new password" },
    });
    assert.equal(reset.status, 400);
    assert.equal(t.resets.length, 0);
  });

  it("stops mailing an address after its limit without changing the answer", async () => {
    const t = setup();
    await t.signUp("target@example.com");
    const max = RESET_LIMITS.requestPerAddress.max;
    for (let i = 0; i < max + 2; i++) {
      // A different IP each time: only the address limit applies.
      const res = await t.requestReset("TARGET@example.com", `198.51.100.${i + 1}`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), RESET_REQUEST_RESPONSE);
    }
    assert.equal(t.mails.length, max);
  });

  it("limits reset requests and submissions per IP", async () => {
    const t = setup();
    const ip = "192.0.2.50";
    for (let i = 0; i < RESET_LIMITS.requestPerIp.max; i++) {
      assert.equal((await t.requestReset(`user${i}@example.com`, ip)).status, 200);
    }
    const limited = await t.requestReset("one-more@example.com", ip);
    assert.equal(limited.status, 429);
    assert.equal((await t.requestReset("one-more@example.com", "192.0.2.51")).status, 200);

    for (let i = 0; i < RESET_LIMITS.resetPerIp.max; i++) {
      const res = await t.call("/reset-password", {
        body: { token: `guess${i}`, newPassword: "a brand new password" },
        ip,
      });
      assert.equal(res.status, 400);
    }
    const guessing = await t.call("/reset-password", {
      body: { token: "guess-more", newPassword: "a brand new password" },
      ip,
    });
    assert.equal(guessing.status, 429);
  });
});

describe("reset limit helpers", () => {
  it("counts in fixed windows", async () => {
    let now = 0;
    const counter = memoryLimitCounter(() => now);
    assert.equal(await counter.hit("k", 60), 1);
    assert.equal(await counter.hit("k", 60), 2);
    now = 59_999;
    assert.equal(await counter.hit("k", 60), 3);
    now = 60_000;
    assert.equal(await counter.hit("k", 60), 1);
  });

  it("keys addresses by hash and IPs by the proxy's single forwarded address", () => {
    const key = addressKey("someone@example.com");
    assert.ok(!key.includes("someone"));
    assert.equal(key, addressKey("someone@example.com"));
    assert.equal(clientIp(new Headers({ "x-forwarded-for": " 203.0.113.9 , 10.0.0.1" })), "203.0.113.9");
    assert.equal(clientIp(new Headers()), "unknown");
  });
});
