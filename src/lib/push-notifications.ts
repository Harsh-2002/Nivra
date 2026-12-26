"use client";
import { useEffect, useState } from "react";
import { api } from "./client";

export const notificationPromptKey = "nivra-notification-prompt";
export const notificationUpdate = "nivra:notifications-updated";

export function canUseDeviceNotifications() {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function rememberNotificationChoice(choice: "enabled" | "dismissed") {
  try {
    localStorage.setItem(notificationPromptKey, choice);
  } catch {}
  window.dispatchEvent(new Event(notificationUpdate));
}

export async function deviceNotificationsEnabled() {
  if (!canUseDeviceNotifications() || Notification.permission !== "granted")
    return false;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return false;
  const hash = Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(subscription.endpoint),
      ),
    ),
  )
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
  const state = await api<{ hashes: { hash: string }[] }>(
    "calendar/subscriptions",
  );
  return state.hashes.some((value) => value.hash === hash);
}

const blocked =
  "Notifications are blocked. Allow them in your browser’s site settings, then try again.";

function notificationsBlocked() {
  return Notification.permission === "denied";
}

async function pushRegistration() {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await navigator.serviceWorker.register(
          process.env.NODE_ENV === "production"
            ? "/sw.js"
            : "/sw.js?development=1",
        );
        return navigator.serviceWorker.ready;
      })(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Worker timeout")), 10000);
      }),
    ]);
  } catch {
    throw new Error(
      "Nivra’s notification worker couldn’t start. Reload this page and try again.",
    );
  } finally {
    clearTimeout(timeout);
  }
}

export async function prepareDeviceNotifications() {
  const [registration, { publicKey }] = await Promise.all([
    pushRegistration(),
    api<{ publicKey: string }>("calendar/subscriptions", {
      signal: AbortSignal.timeout(10000),
    }).catch((error) => {
      if (error instanceof DOMException && error.name === "TimeoutError")
        throw new Error(
          "Nivra didn’t respond. Check your connection and try again.",
        );
      throw error;
    }),
  ]);
  const decoded = atob(publicKey.replace(/-/g, "+").replace(/_/g, "/"));
  const key = Uint8Array.from(decoded, (char) => char.charCodeAt(0));

  return async () => {
    if (notificationsBlocked()) throw new Error(blocked);
    let subscription: PushSubscription;
    try {
      // Let subscribe request permission directly from the user's click.
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
    } catch (error) {
      const cause = error as { name?: string; message?: string } | null;
      if (cause?.name === "NotAllowedError") {
        throw new Error(
          notificationsBlocked()
            ? blocked
            : "Notification permission wasn’t granted. You can try again.",
        );
      }
      if (
        cause?.name === "AbortError" ||
        /push service/i.test(cause?.message ?? "")
      ) {
        throw new Error(
          "Your browser’s push service is unavailable. Check that push messaging is enabled in your browser and allowed on your network, then try again.",
        );
      }
      throw error;
    }
    await api("calendar/subscriptions", {
      method: "POST",
      body: JSON.stringify(subscription.toJSON()),
    });
    rememberNotificationChoice("enabled");
  };
}

export function useNotificationPreparation(needed: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [preparation, setPreparation] = useState<{
    enable?: () => Promise<void>;
    error?: string;
  }>();
  useEffect(() => {
    if (!needed) return;
    let active = true;
    void prepareDeviceNotifications().then(
      (enable) => {
        if (active) setPreparation({ enable });
      },
      (error) => {
        if (active) setPreparation({ error: notificationError(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [needed, attempt]);
  return {
    ...preparation,
    retry: () => {
      setPreparation(undefined);
      setAttempt((value) => value + 1);
    },
  };
}

export async function disableDeviceNotifications() {
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription) {
    await api("calendar/subscriptions", {
      method: "DELETE",
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    await subscription.unsubscribe();
  }
  rememberNotificationChoice("dismissed");
}

export function notificationError(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Notifications could not be set up. Try again.";
}
