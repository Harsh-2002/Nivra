"use client";
import { useEffect, useState } from "react";
import { Bell, Loader2 } from "lucide-react";
import {
  canUseDeviceNotifications,
  deviceNotificationsEnabled,
  notificationError,
  notificationPromptKey,
  notificationUpdate,
  rememberNotificationChoice,
  useNotificationPreparation,
} from "@/lib/push-notifications";
import { Button } from "./ui/button";

export function NotificationSetup() {
  const [visible, setVisible] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const preparation = useNotificationPreparation(visible);
  useEffect(() => {
    let active = true;
    const check = async () => {
      if (!canUseDeviceNotifications() || Notification.permission === "denied")
        return;
      try {
        if (localStorage.getItem(notificationPromptKey) === "dismissed") {
          if (active) setVisible(false);
          return;
        }
        const enabled = await deviceNotificationsEnabled();
        if (active) setVisible(!enabled);
      } catch {}
    };
    void check();
    window.addEventListener(notificationUpdate, check);
    return () => {
      active = false;
      window.removeEventListener(notificationUpdate, check);
    };
  }, []);
  if (!visible) return null;
  return (
    <section className="notification-setup" aria-label="Device reminders">
      <div className="notification-setup-copy">
        <Bell size={18} aria-hidden="true" />
        <div>
          <h2>Get reminders on this device</h2>
          <p>Get a notification when a task or event is due.</p>
        </div>
      </div>
      <div className="notification-setup-actions">
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            rememberNotificationChoice("dismissed");
            setVisible(false);
          }}
        >
          Not now
        </Button>
        <Button
          disabled={busy || (!preparation.enable && !preparation.error)}
          onClick={() => {
            if (!preparation.enable) {
              preparation.retry();
              return;
            }
            setBusy(true);
            setError("");
            void preparation
              .enable()
              .then(() => setVisible(false))
              .catch((error) => setError(notificationError(error)))
              .finally(() => setBusy(false));
          }}
        >
          {busy && <Loader2 size={16} className="animate-spin" />}
          {preparation.error
            ? "Retry setup"
            : preparation.enable
              ? "Enable notifications"
              : "Preparing…"}
        </Button>
      </div>
      {(error || preparation.error) && (
        <p className="form-error" role="alert">
          {error || preparation.error}
        </p>
      )}
    </section>
  );
}
