import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const b64url = (value: string | Buffer) =>
  Buffer.from(value).toString("base64url");

test("the owner can configure, link and use OIDC login without creating another owner", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "nivra-oidc-"));
  process.env.NIVRA_DATA_DIR = directory;
  const origin = "http://localhost:3000";
  process.env.NIVRA_PUBLIC_URL = origin;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: "jwk" }) as {
    n?: string;
    e?: string;
  };
  let expected: {
    nonce: string;
    challenge: string;
    clientId: string;
    clientSecret: string;
  } | null = null;
  const claims = {
    sub: "owner-pairwise-sub",
    email: "owner@example.test",
    email_verified: false,
    name: "Pocket ID Owner",
    preferred_username: "owner",
  };
  let issuer = "";
  const signIdToken = () => {
    assert.ok(expected);
    const header = b64url(
      JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-key" }),
    );
    const payload = b64url(
      JSON.stringify({
        iss: issuer,
        aud: expected.clientId,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        nonce: expected.nonce,
        ...claims,
      }),
    );
    const input = `${header}.${payload}`;
    const signature = sign("RSA-SHA256", Buffer.from(input), privateKey);
    return `${input}.${signature.toString("base64url")}`;
  };
  const provider = createServer(async (req, res) => {
    const url = new URL(req.url || "/", issuer || "http://127.0.0.1");
    if (
      req.method === "GET" &&
      url.pathname === "/.well-known/openid-configuration"
    ) {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "profile", "email"],
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/jwks") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          keys: [
            {
              kty: "RSA",
              use: "sig",
              alg: "RS256",
              kid: "test-key",
              n: jwk.n,
              e: jwk.e,
            },
          ],
        }),
      );
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      assert.ok(expected);
      assert.equal(body.get("code"), "test-code");
      assert.equal(body.get("client_id"), expected.clientId);
      assert.equal(body.get("client_secret"), expected.clientSecret);
      assert.match(
        body.get("redirect_uri") || "",
        /\/api\/auth\/callback\/oidc$/,
      );
      const verifier = body.get("code_verifier") || "";
      assert.equal(
        createHash("sha256").update(verifier).digest("base64url"),
        expected.challenge,
      );
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          access_token: "provider-access-token",
          refresh_token: "provider-refresh-token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid profile email",
          id_token: signIdToken(),
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/userinfo") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(claims));
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) =>
    provider.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  issuer = `http://127.0.0.1:${address.port}`;

  const apiRoutes = await import("../src/app/api/v1/[...path]/route");
  const authRoutes = await import("../src/app/api/auth/[...all]/route");
  const { sqlite } = await import("../src/lib/server/db");
  const { stopJobWorker } = await import("../src/lib/server/jobs");

  const cookieHeader = (jar: Record<string, string>) =>
    Object.entries(jar)
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  const updateJar = (jar: Record<string, string>, result: Response) => {
    for (const cookie of result.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (!value || /max-age=0/i.test(cookie)) delete jar[name];
      else jar[name] = value;
    }
  };
  const api = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    route: string,
    jar: Record<string, string>,
    body?: unknown,
  ) => {
    const pathParts = route.split("/");
    const result = await apiRoutes[method](
      new Request(`${origin}/api/v1/${route}`, {
        method,
        headers: {
          origin,
          ...(Object.keys(jar).length ? { cookie: cookieHeader(jar) } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({ path: pathParts }) },
    );
    updateJar(jar, result);
    return result;
  };
  const authCall = async (
    method: "GET" | "POST",
    route: string,
    jar: Record<string, string>,
    body?: unknown,
  ) => {
    const result = await authRoutes[method](
      new Request(`${origin}/api/auth/${route}`, {
        method,
        headers: {
          origin,
          ...(Object.keys(jar).length ? { cookie: cookieHeader(jar) } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    updateJar(jar, result);
    return result;
  };
  const startProviderFlow = async (
    method: "sign-in/social" | "link-social",
    jar: Record<string, string>,
  ) => {
    const response = await authCall("POST", method, jar, {
      provider: "oidc",
      callbackURL: "/",
    });
    assert.equal(response.status, 200, await response.clone().text());
    const payload = (await response.json()) as { url?: string };
    assert.ok(payload.url, "Better Auth returned an authorization URL");
    const authorization = new URL(payload.url);
    assert.equal(authorization.origin, issuer);
    assert.equal(authorization.pathname, "/authorize");
    assert.equal(
      authorization.searchParams.get("code_challenge_method"),
      "S256",
    );
    assert.equal(
      authorization.searchParams.get("redirect_uri"),
      `${origin}/api/auth/callback/oidc`,
    );
    expected = {
      nonce: authorization.searchParams.get("nonce") || "",
      challenge: authorization.searchParams.get("code_challenge") || "",
      clientId: "nivra-test-client",
      clientSecret: "nivra-test-client-secret",
    };
    assert.ok(expected.nonce);
    return authorization.searchParams.get("state") || "";
  };
  const finishProviderFlow = async (
    jar: Record<string, string>,
    state: string,
  ) =>
    authCall(
      "GET",
      `callback/oidc?code=test-code&state=${encodeURIComponent(state)}`,
      jar,
    );

  try {
    const ownerJar: Record<string, string> = {};
    const setup = await api("POST", "setup", ownerJar, {
      name: "OIDC Owner",
      username: "oidcowner",
      password: "Fixture-oidc-password-123",
    });
    assert.equal(setup.status, 200, await setup.clone().text());
    const setupBody = (await setup.json()) as { recoveryCode: string };
    assert.ok(setupBody.recoveryCode);
    const originalUser = sqlite()
      .prepare("SELECT id,name,username,email FROM user")
      .get() as { id: string; name: string; username: string; email: string };
    const originalAccountCount = (
      sqlite().prepare("SELECT count(*) AS n FROM account").get() as {
        n: number;
      }
    ).n;

    const initialStatus = await api("GET", "status", ownerJar);
    assert.equal(initialStatus.status, 200);
    assert.deepEqual(((await initialStatus.json()) as { sso?: unknown }).sso, {
      available: false,
      label: "Pocket ID",
    });
    const initialSso = await api("GET", "account-sso", ownerJar);
    assert.equal(initialSso.status, 200);
    const initialSsoBody = (await initialSso.json()) as Record<string, unknown>;
    assert.equal(initialSsoBody.configured, false);
    assert.equal(initialSsoBody.revision, 0);
    assert.equal(
      initialSsoBody.redirectUri,
      `${origin}/api/auth/callback/oidc`,
    );
    assert.equal(
      (await api("GET", "account-sso", {})).status,
      401,
      "unauthenticated SSO settings are rejected",
    );

    const invalid = await api("PATCH", "account-sso", ownerJar, {
      revision: 0,
      enabled: true,
      displayName: "Pocket ID",
      issuer: "http://idp.example.test",
      clientId: "nivra-test-client",
      clientSecret: "nivra-test-client-secret",
      scopes: ["openid", "profile", "email"],
    });
    assert.equal(invalid.status, 400);
    assert.match(
      ((await invalid.json()) as { error: string }).error,
      /HTTPS outside localhost/,
    );

    const saved = await api("PATCH", "account-sso", ownerJar, {
      revision: 0,
      enabled: true,
      displayName: "Pocket ID",
      issuer: `${issuer}/`,
      clientId: "nivra-test-client",
      clientSecret: "nivra-test-client-secret",
      scopes: ["openid", "profile", "email"],
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    const savedBody = (await saved.json()) as Record<string, unknown>;
    assert.equal(savedBody.configured, true);
    assert.equal(savedBody.enabled, true);
    assert.equal(savedBody.issuer, issuer);
    assert.equal(savedBody.hasClientSecret, true);
    assert.equal(savedBody.revision, 1);
    assert.equal(savedBody.linked, false);
    assert.ok(!JSON.stringify(savedBody).includes("nivra-test-client-secret"));
    const sealedRow = sqlite()
      .prepare("SELECT configuration FROM oidc_configuration WHERE id=1")
      .get() as { configuration: Buffer };
    assert.ok(
      !sealedRow.configuration
        .toString("utf8")
        .includes("nivra-test-client-secret"),
    );

    const stale = await api("PATCH", "account-sso", ownerJar, {
      revision: 0,
      enabled: true,
      displayName: "Changed",
      issuer,
      clientId: "nivra-test-client",
      scopes: ["openid", "profile", "email"],
    });
    assert.equal(stale.status, 409);
    const renamed = await api("PATCH", "account-sso", ownerJar, {
      revision: 1,
      enabled: true,
      displayName: "Pocket ID",
      issuer,
      clientId: "nivra-test-client",
      scopes: ["openid", "profile", "email"],
    });
    assert.equal(renamed.status, 200, await renamed.clone().text());
    const renamedBody = (await renamed.json()) as {
      hasClientSecret: boolean;
      revision: number;
    };
    assert.equal(renamedBody.hasClientSecret, true);
    assert.equal(renamedBody.revision, 2);

    const linkState = await startProviderFlow("link-social", ownerJar);
    const linked = await finishProviderFlow(ownerJar, linkState);
    assert.ok([200, 302].includes(linked.status));
    const account = sqlite()
      .prepare(
        "SELECT account_id,user_id,access_token,refresh_token,id_token FROM account WHERE provider_id='oidc'",
      )
      .get() as {
      account_id: string;
      user_id: string;
      access_token: string | null;
      refresh_token: string | null;
      id_token: string | null;
    };
    assert.equal(account.account_id, claims.sub);
    assert.equal(account.user_id, originalUser.id);
    assert.equal(account.access_token, null);
    assert.equal(account.refresh_token, null);
    assert.equal(account.id_token, null);
    assert.equal(
      (
        sqlite().prepare("SELECT count(*) AS n FROM user").get() as {
          n: number;
        }
      ).n,
      1,
    );
    assert.deepEqual(
      sqlite().prepare("SELECT id,name,username,email FROM user").get(),
      originalUser,
    );

    const linkedSso = (await (
      await api("GET", "account-sso", ownerJar)
    ).json()) as {
      linked: boolean;
    };
    assert.equal(linkedSso.linked, true);
    const linkedStatus = (await (
      await api("GET", "status", ownerJar)
    ).json()) as {
      sso: { available: boolean; label: string };
    };
    assert.deepEqual(linkedStatus.sso, { available: true, label: "Pocket ID" });

    const loginJar: Record<string, string> = {};
    const loginState = await startProviderFlow("sign-in/social", loginJar);
    const loggedIn = await finishProviderFlow(loginJar, loginState);
    assert.ok(
      [200, 302].includes(loggedIn.status),
      await loggedIn.clone().text(),
    );
    const sessionResponse = await authCall("GET", "get-session", loginJar);
    assert.equal(sessionResponse.status, 200);
    const session = (await sessionResponse.json()) as {
      user?: { id: string };
    } | null;
    assert.equal(session?.user?.id, originalUser.id);

    const unlinked = await api("DELETE", "account-sso/link", loginJar);
    assert.equal(unlinked.status, 200, await unlinked.clone().text());
    assert.equal(
      sqlite().prepare("SELECT 1 FROM account WHERE provider_id='oidc'").get(),
      undefined,
    );
    const afterUnlinkStatus = (await (
      await api("GET", "status", loginJar)
    ).json()) as {
      sso: { available: boolean };
    };
    assert.equal(afterUnlinkStatus.sso.available, false);

    // Even an IdP email matching the local owner must not implicitly link.
    claims.email = originalUser.email;
    claims.email_verified = true;
    const rejectedJar: Record<string, string> = {};
    const rejectedState = await startProviderFlow(
      "sign-in/social",
      rejectedJar,
    );
    const rejected = await finishProviderFlow(rejectedJar, rejectedState);
    assert.equal(rejected.status, 302);
    assert.match(
      rejected.headers.get("location") || "",
      /\/oauth\/error\?error=/,
    );
    assert.equal(
      await authCall("GET", "get-session", rejectedJar).then((r) => r.json()),
      null,
    );
    assert.equal(
      sqlite().prepare("SELECT 1 FROM account WHERE provider_id='oidc'").get(),
      undefined,
    );
    assert.equal(
      (
        sqlite().prepare("SELECT count(*) AS n FROM user").get() as {
          n: number;
        }
      ).n,
      1,
    );
    assert.equal(
      (
        sqlite().prepare("SELECT count(*) AS n FROM account").get() as {
          n: number;
        }
      ).n,
      originalAccountCount,
    );

    const reLinkState = await startProviderFlow("link-social", loginJar);
    const reLinked = await finishProviderFlow(loginJar, reLinkState);
    assert.ok([200, 302].includes(reLinked.status));
    const accountBeforeRecover = sqlite()
      .prepare("SELECT 1 FROM account WHERE provider_id='oidc'")
      .get();
    assert.ok(accountBeforeRecover);

    const recover = await api(
      "POST",
      "recover",
      {},
      {
        password: "Fixture-new-password-123",
        code: setupBody.recoveryCode,
      },
    );
    assert.equal(recover.status, 200, await recover.clone().text());
    assert.equal(
      sqlite().prepare("SELECT 1 FROM account WHERE provider_id='oidc'").get(),
      undefined,
      "recovery removes the linked OIDC identity",
    );
    assert.ok(
      sqlite().prepare("SELECT 1 FROM oidc_configuration").get(),
      "recovery preserves the OIDC provider configuration",
    );
    assert.equal(
      (
        sqlite().prepare("SELECT count(*) AS n FROM session").get() as {
          n: number;
        }
      ).n,
      0,
    );

    const recoveredJar: Record<string, string> = {};
    const passwordLogin = await authCall(
      "POST",
      "sign-in/username",
      recoveredJar,
      { username: "oidcowner", password: "Fixture-new-password-123" },
    );
    assert.equal(passwordLogin.status, 200);
    const recoveredSso = (await (
      await api("GET", "account-sso", recoveredJar)
    ).json()) as { linked: boolean; revision: number };
    assert.equal(recoveredSso.linked, false);
    const cleared = await api("PATCH", "account-sso", recoveredJar, {
      revision: recoveredSso.revision,
      enabled: false,
      displayName: "Pocket ID",
      issuer,
      clientId: "nivra-test-client",
      clearClientSecret: true,
      scopes: ["openid", "profile", "email"],
    });
    assert.equal(cleared.status, 200, await cleared.clone().text());
    const clearedBody = (await cleared.json()) as {
      hasClientSecret: boolean;
      enabled: boolean;
      revision: number;
    };
    assert.equal(clearedBody.hasClientSecret, false);
    assert.equal(clearedBody.enabled, false);

    const removed = await api("DELETE", "account-sso", recoveredJar);
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { ok: true });
    assert.equal(
      sqlite().prepare("SELECT 1 FROM oidc_configuration").get(),
      undefined,
    );
  } finally {
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    await stopJobWorker();
    sqlite().close();
    await rm(directory, { recursive: true, force: true });
  }
});
