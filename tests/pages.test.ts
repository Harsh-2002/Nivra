import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { PageDetail } from "../src/lib/pages";

test("Pages keep private drafts and revisioned public snapshots separate", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "nivra-pages-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const origin = "http://localhost:3015";
  process.env.NIVRA_DATA_DIR = directory;
  process.env.NIVRA_PUBLIC_URL = origin;
  const api = await import("../src/app/api/v1/[...path]/route");
  const draftFrame = await import("../src/app/api/pages/draft/frame/route");
  const share = await import("../src/app/share/[token]/route");
  const shareFrame = await import("../src/app/share/[token]/frame/route");
  let cookie = "";
  const frameHeaders = {
    "sec-fetch-dest": "iframe",
    "sec-fetch-site": "same-origin",
  };
  const call = (
    route: string,
    method = "GET",
    input?: unknown,
    headers: HeadersInit = { cookie },
  ) =>
    api.GET(
      new Request(`${origin}/api/v1/${route}`, {
        method,
        headers: {
          ...Object.fromEntries(new Headers(headers)),
          origin,
          "content-type": "application/json",
        },
        body: input === undefined ? undefined : JSON.stringify(input),
      }),
      { params: Promise.resolve({ path: route.split("?")[0].split("/") }) },
    );
  const setup = await call("setup", "POST", {
    name: "Pages Test Owner",
    username: "pages",
    password: `Test-${randomUUID()}`,
  });
  assert.equal(setup.status, 200);
  cookie = setup.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");

  const draft = {
    title: "Weather diagram",
    html: '<!doctype html><h1>Version one</h1><button id="toggle">Toggle</button>',
  };
  assert.equal((await call("pages", "GET", undefined, {})).status, 401);
  assert.equal(
    (await call("pages", "POST", { ...draft, html: " " })).status,
    400,
  );
  const first = await call("pages", "POST", draft, {
    cookie,
    "idempotency-key": "pages-test-key",
  });
  assert.equal(first.status, 201);
  const created = (await first.json()) as PageDetail;
  const saved = `pages/${created.id}`;
  assert.equal(created.url, `${origin}/pages?page=${created.id}`);
  assert.equal(created.html, undefined);
  const matching = await (await call("pages?q=weather")).json();
  assert.equal(matching.total, 1);
  assert.equal(matching.items[0].html, undefined);
  assert.equal(
    (await (await call(`${saved}?source=1`)).json()).html,
    draft.html,
  );
  assert.equal((await call(`${saved}/frame`)).status, 404);
  assert.equal(
    (
      await call(`${saved}/frame`, "GET", undefined, {
        cookie,
        ...frameHeaders,
        "sec-fetch-site": "cross-site",
      })
    ).status,
    404,
  );
  const frame = await call(`${saved}/frame`, "GET", undefined, {
    cookie,
    ...frameHeaders,
  });
  assert.equal(frame.status, 200);
  assert.equal(
    frame.headers.get("cross-origin-resource-policy"),
    "cross-origin",
  );
  assert.match(
    frame.headers.get("content-security-policy") ?? "",
    /sandbox allow-scripts.*connect-src 'none'.*frame-src 'none'/,
  );
  assert.match(await frame.text(), /&lt;h1&gt;Version one/);

  const draftRequest = (headers: HeadersInit, source = "<p>Unsaved demo</p>") =>
    draftFrame.POST(
      new Request(`${origin}/api/pages/draft/frame`, {
        method: "POST",
        headers: {
          ...Object.fromEntries(new Headers(headers)),
          "content-type": "text/plain",
        },
        body: `source=${JSON.stringify(source)}\r\n`,
      }),
    );
  assert.equal((await draftRequest(frameHeaders)).status, 401);
  assert.equal((await draftRequest({ cookie })).status, 404);
  assert.equal(
    (
      await draftRequest({
        ...frameHeaders,
        origin: "https://example.com",
        cookie,
      })
    ).status,
    403,
  );
  assert.equal(
    (await draftRequest({ ...frameHeaders, cookie }, "é".repeat(1024 * 1024)))
      .status,
    400,
  );
  const draftPreview = await draftRequest({ ...frameHeaders, cookie, origin });
  assert.equal(draftPreview.status, 200);
  assert.match(await draftPreview.text(), /&lt;p&gt;Unsaved demo/);
  assert.equal((await (await call("pages")).json()).total, 1);

  for (const access of ["read", "full"]) {
    const key = await call("ai-connections", "POST", {
      action: "create-key",
      name: `Pages ${access}`,
      access,
    });
    assert.equal(key.status, 201);
    const headers = { authorization: `Bearer ${(await key.json()).key}` };
    assert.equal((await call(saved, "GET", undefined, headers)).status, 200);
    assert.equal(
      (await call("pages", "POST", draft, headers)).status,
      access === "read" ? 403 : 201,
    );
    assert.equal(
      (await call(`${saved}/publication`, "POST", { revision: 1 }, headers))
        .status,
      403,
    );
    assert.equal(
      (await call(saved, "DELETE", { revision: 1 }, headers)).status,
      403,
    );
  }

  const publish = async (revision: number) => {
    const result = await call(`${saved}/publication`, "POST", { revision });
    assert.equal(result.status, 200);
    return (await result.json()) as PageDetail;
  };
  const view = (token: string, frame = false) => {
    const request = new Request(
      `${origin}/share/${token}${frame ? "/frame" : ""}`,
      { headers: frame ? frameHeaders : {} },
    );
    return (frame ? shareFrame : share).GET(request, {
      params: Promise.resolve({ token }),
    });
  };
  const published = await publish(1);
  const token = new URL(published.publication!.url).pathname.split("/").at(-1)!;
  assert.equal((await view(token)).status, 200);
  assert.match(await (await view(token, true)).text(), /Version one/);
  assert.equal(
    (await call(saved, "PATCH", { revision: 1, html: "<h2>Version two</h2>" }))
      .status,
    200,
  );
  assert.equal(
    (await call(saved, "PATCH", { revision: 1, title: "Outdated" })).status,
    409,
  );
  assert.match(await (await view(token, true)).text(), /Version one/);
  const { startBackup, verifyBackup, restoreBackup } =
    await import("../src/lib/server/backups");
  const { masterKey, deriveKey } = await import("../src/lib/server/encryption");
  const backup = await startBackup();
  await verifyBackup(backup.id);
  const restored = join(directory, "restored");
  await restoreBackup(backup.id, restored);
  const recovered = new Database(join(restored, "nivra.sqlite"));
  try {
    recovered.pragma("cipher='chacha20'");
    recovered.pragma(
      `key='${deriveKey(masterKey(restored, true), "sqlite").toString("hex")}'`,
    );
    assert.deepEqual(
      recovered
        .prepare(
          `SELECT draft.html AS draft, public.html AS published, public.token
           FROM pages AS draft JOIN page_publications AS public ON public.page_id = draft.id
           WHERE draft.id = ?`,
        )
        .get(created.id),
      { draft: "<h2>Version two</h2>", published: draft.html, token },
    );
  } finally {
    recovered.close();
  }
  assert.equal((await publish(2)).publication?.url, published.publication?.url);
  assert.match(await (await view(token, true)).text(), /Version two/);
  assert.equal(
    (await call(`${saved}/publication`, "DELETE", { revision: 2 })).status,
    200,
  );
  assert.equal((await view(token)).status, 404);
  assert.equal((await view(token, true)).status, 404);
  const replacement = await publish(2);
  assert.notEqual(replacement.publication?.url, published.publication?.url);
  assert.equal((await call(saved, "DELETE", { revision: 2 })).status, 200);
  const replacementToken = new URL(replacement.publication!.url).pathname
    .split("/")
    .at(-1)!;
  assert.equal((await view(replacementToken)).status, 404);
});
