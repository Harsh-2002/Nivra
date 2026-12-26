import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

test("notification checks avoid native push access without permission and verify granted subscriptions", async () => {
  const saved = new Map(
    ["window", "navigator", "Notification", "fetch"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  let permission = "default",
    nativeChecks = 0,
    requests = 0,
    registered = true;
  const endpoint = "https://push.example.test/subscription";
  const notifications = {
    get permission() {
      return permission;
    },
  };
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { configurable: true, value });
  define("window", {
    isSecureContext: true,
    PushManager: {},
    Notification: notifications,
  });
  define("Notification", notifications);
  define("navigator", {
    serviceWorker: {
      async getRegistration() {
        nativeChecks++;
        return {
          pushManager: {
            async getSubscription() {
              nativeChecks++;
              return { endpoint };
            },
          },
        };
      },
    },
  });
  define("fetch", async (url: string) => {
    requests++;
    assert.equal(url, "/api/v1/calendar/subscriptions");
    return Response.json({
      hashes: registered
        ? [{ hash: createHash("sha256").update(endpoint).digest("hex") }]
        : [],
    });
  });
  try {
    const { deviceNotificationsEnabled } =
      await import("../src/lib/push-notifications");
    for (const value of ["default", "denied"]) {
      permission = value;
      assert.equal(await deviceNotificationsEnabled(), false);
    }
    assert.equal(nativeChecks, 0);
    assert.equal(requests, 0);
    permission = "granted";
    assert.equal(await deviceNotificationsEnabled(), true);
    registered = false;
    assert.equal(await deviceNotificationsEnabled(), false);
    assert.equal(nativeChecks, 4);
    assert.equal(requests, 2);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("notification enrollment subscribes during the click and can retry a failed server save", async () => {
  const globals = [
    "window",
    "navigator",
    "Notification",
    "fetch",
    "localStorage",
  ];
  const saved = globals.map((key) =>
    Object.getOwnPropertyDescriptor(globalThis, key),
  );
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { configurable: true, value });
  let userGesture = false;
  let subscriptions = 0;
  let saves = 0;
  let subscriptionFailure: DOMException | undefined;
  let permission: NotificationPermission = "default";
  let choice: string | undefined;
  const payload = { endpoint: "https://push.example.test/subscription" };
  const registration = {
    pushManager: {
      async subscribe(options: PushSubscriptionOptionsInit) {
        assert.equal(userGesture, true);
        assert.equal(options.userVisibleOnly, true);
        assert.deepEqual(
          options.applicationServerKey,
          new Uint8Array([4, 255]),
        );
        subscriptions++;
        if (subscriptionFailure) throw subscriptionFailure;
        return { toJSON: () => payload };
      },
    },
  };
  define("window", new EventTarget());
  define("localStorage", {
    setItem: (_key: string, value: string) => {
      choice = value;
    },
  });
  define("Notification", {
    get permission() {
      return permission;
    },
  });
  define("navigator", {
    serviceWorker: {
      async register() {
        return registration;
      },
      ready: Promise.resolve(registration),
    },
  });
  define("fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/v1/calendar/subscriptions");
    if (init.method !== "POST") return Response.json({ publicKey: "BP8" });
    assert.deepEqual(JSON.parse(String(init.body)), payload);
    if (++saves === 1)
      return Response.json({ error: "Save failed" }, { status: 503 });
    return Response.json({ ok: true });
  });
  try {
    const { prepareDeviceNotifications } =
      await import("../src/lib/push-notifications");
    const enable = await prepareDeviceNotifications();
    assert.equal(subscriptions, 0);
    function click() {
      userGesture = true;
      const pending = enable();
      userGesture = false;
      return pending;
    }
    await assert.rejects(click(), /Save failed/);
    assert.equal(choice, undefined);
    await click();
    assert.equal(choice, "enabled");
    subscriptionFailure = new DOMException("Push service error", "AbortError");
    await assert.rejects(click(), /browser’s push service is unavailable/);
    subscriptionFailure = new DOMException(
      "Permission dismissed",
      "NotAllowedError",
    );
    await assert.rejects(click(), /permission wasn’t granted/);
    permission = "denied";
    await assert.rejects(click(), /Notifications are blocked/);
    assert.equal(subscriptions, 4);
    assert.equal(saves, 2);
  } finally {
    globals.forEach((key, i) => {
      const descriptor = saved[i];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});
