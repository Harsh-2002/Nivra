"use client";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { api, authRequest } from "@/lib/client";
import { notify } from "@/lib/feedback";
import { useConfirm } from "./confirm-provider";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
type AccountSso = {
  configured: boolean;
  enabled: boolean;
  displayName: string;
  issuer: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string[];
  redirectUri: string;
  revision: number;
  linked: boolean;
};
export function OidcSettings({
  beforeAction,
  onGuardChange,
}: {
  beforeAction?: () => Promise<boolean>;
  onGuardChange?: (blocked: boolean) => void;
}) {
  const confirm = useConfirm();
  const [data, setData] = useState<AccountSso | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [scopes, setScopes] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const [version, setVersion] = useState(0);
  const apply = useCallback((value: AccountSso) => {
    setData(value);
    setDisplayName(value.displayName);
    setIssuer(value.issuer);
    setClientId(value.clientId);
    setClientSecret("");
    setClearSecret(false);
    setScopes(value.scopes.join(" "));
    setEnabled(value.enabled);
    setCopied(false);
  }, []);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    api<AccountSso>("account-sso", { signal: controller.signal })
      .then((value) => {
        if (!active) return;
        apply(value);
        setError("");
      })
      .catch((e) => {
        if (!active || controller.signal.aborted) return;
        setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [version, apply]);
  useEffect(() => {
    onGuardChange?.(busy);
    return () => onGuardChange?.(false);
  }, [busy, onGuardChange]);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (beforeAction && !(await beforeAction()))
        throw new Error("Save your current note before continuing.");
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function linkAccount() {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      if (beforeAction && !(await beforeAction()))
        throw new Error("Save your current note before continuing.");
      const result = await authRequest("link-social", {
        provider: "oidc",
        callbackURL: "/",
      });
      if (typeof result?.url !== "string" || !result.url)
        throw new Error("Account linking could not start. Try again.");
      window.location.assign(result.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setError("");
    } catch {
      setError("Copy is unavailable. Select and copy the redirect URI.");
    }
  }
  if (!data) {
    return (
      <div className="settings-section" aria-busy={loading}>
        {error ? (
          <>
            <p className="form-error" role="alert">
              {error}
            </p>
            <Button
              variant="outline"
              onClick={() => {
                setError("");
                setLoading(true);
                setVersion((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </>
        ) : (
          <p className="backup-state" role="status">
            <Loader2 size={14} className="animate-spin" />
            Loading single sign-on…
          </p>
        )}
      </div>
    );
  }
  const label = data.displayName.trim() || "Pocket ID";
  return (
    <div className="passkey-settings">
      <div className="settings-section-heading">
        <h2>Single sign-on</h2>
        <p>
          Sign in with Pocket ID or another OpenID Connect provider. Password
          and passkey sign-in stay available.
        </p>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="settings-status" role="status">
          <Check size={14} />
          {message}
        </p>
      )}
      <div className="field">
        <Label htmlFor="sso-redirect-uri">Redirect URI</Label>
        <div className="ai-copy-row">
          <Input
            id="sso-redirect-uri"
            value={data.redirectUri}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={busy}
            aria-label={copied ? "Redirect URI copied" : "Copy redirect URI"}
            onClick={() => void copy(data.redirectUri)}
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
          </Button>
        </div>
        <p className="field-hint" role="status">
          {copied
            ? "Redirect URI copied."
            : "Add this callback URL to your identity provider."}
        </p>
      </div>
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const result = await api<AccountSso>("account-sso", {
              method: "PATCH",
              body: JSON.stringify({
                revision: data.revision,
                enabled,
                displayName: displayName.trim(),
                issuer: issuer.trim(),
                clientId: clientId.trim(),
                ...(clientSecret ? { clientSecret } : {}),
                ...(clearSecret ? { clearClientSecret: true } : {}),
                scopes: scopes
                  .split(/\s+/)
                  .map((scope) => scope.trim())
                  .filter(Boolean),
              }),
            });
            apply(result);
            setMessage("Single sign-on settings saved.");
            notify.success("Single sign-on settings saved.");
          });
        }}
      >
        <div className="field">
          <Label htmlFor="sso-display-name">Display name</Label>
          <Input
            id="sso-display-name"
            value={displayName}
            maxLength={80}
            required
            disabled={busy}
            placeholder="Pocket ID"
            onChange={(e) => setDisplayName(e.target.value)}
          />
          <p className="field-hint">Shown on the sign-in screen.</p>
        </div>
        <div className="field">
          <Label htmlFor="sso-issuer">Issuer URL</Label>
          <Input
            id="sso-issuer"
            type="url"
            inputMode="url"
            value={issuer}
            maxLength={2048}
            required={enabled}
            disabled={busy}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="https://auth.example.com"
            onChange={(e) => setIssuer(e.target.value)}
          />
        </div>
        <div className="field">
          <Label htmlFor="sso-client-id">Client ID</Label>
          <Input
            id="sso-client-id"
            value={clientId}
            maxLength={512}
            required={enabled}
            disabled={busy}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setClientId(e.target.value)}
          />
        </div>
        <div className="field">
          <Label htmlFor="sso-client-secret">Client secret</Label>
          <Input
            id="sso-client-secret"
            type="password"
            value={clientSecret}
            maxLength={4096}
            autoComplete="new-password"
            disabled={busy}
            placeholder={
              data.hasClientSecret
                ? "Leave blank to keep the saved secret"
                : "Client secret"
            }
            onChange={(e) => {
              setClientSecret(e.target.value);
              if (e.target.value) setClearSecret(false);
            }}
          />
          {data.hasClientSecret && (
            <>
              <p className="field-hint">
                {clearSecret
                  ? "The saved secret will be cleared when you save."
                  : "A client secret is saved. Leave this blank to keep it."}
              </p>
              <Label
                className="flex min-h-11 cursor-pointer items-center gap-2.5"
                htmlFor="sso-clear-secret"
              >
                <Checkbox
                  id="sso-clear-secret"
                  checked={clearSecret}
                  disabled={busy}
                  onCheckedChange={(value) => {
                    const checked = value === true;
                    setClearSecret(checked);
                    if (checked) setClientSecret("");
                  }}
                />
                Clear saved client secret
              </Label>
            </>
          )}
        </div>
        <div className="field">
          <Label htmlFor="sso-scopes">Scopes</Label>
          <Input
            id="sso-scopes"
            value={scopes}
            disabled={busy}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="openid profile email"
            onChange={(e) => setScopes(e.target.value)}
          />
          <p className="field-hint">
            Space-separated OIDC scopes. Include openid.
          </p>
        </div>
        <Label
          className="flex min-h-11 cursor-pointer items-center gap-2.5"
          htmlFor="sso-enabled"
        >
          <Checkbox
            id="sso-enabled"
            checked={enabled}
            disabled={busy}
            onCheckedChange={(value) => setEnabled(value === true)}
          />
          Enable single sign-on
        </Label>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 size={15} className="animate-spin" />}
          Save single sign-on
        </Button>
      </form>
      <section aria-labelledby="sso-link-heading">
        <h3 id="sso-link-heading">Account link</h3>
        {data.linked ? (
          <>
            <p className="settings-description" role="status">
              Connected. Sign in with {label} is linked to this Nivra account.
            </p>
            <div className="passkey-actions">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (
                      !(await confirm({
                        title: "Unlink single sign-on account?",
                        description:
                          "You will no longer be able to sign in with your linked provider. Your password and passkeys still work.",
                        action: "Unlink account",
                      }))
                    )
                      return;
                    await api("account-sso/link", { method: "DELETE" });
                    setData((current) =>
                      current ? { ...current, linked: false } : current,
                    );
                    setMessage("Single sign-on account unlinked.");
                    notify.success("Single sign-on account unlinked.");
                  })
                }
              >
                Unlink account
              </Button>
            </div>
          </>
        ) : data.configured && data.enabled ? (
          <>
            <p className="settings-description">
              Link your {label} account to sign in with it. You must stay signed
              in to Nivra while linking.
            </p>
            <div className="passkey-actions">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void linkAccount()}
              >
                Link {label} account
              </Button>
            </div>
          </>
        ) : (
          <p className="settings-description">
            Save and enable single sign-on to link your {label} account.
          </p>
        )}
      </section>
      {data.configured && (
        <div className="settings-row">
          <div>
            <h3>Remove single sign-on</h3>
            <p>
              Delete the provider configuration and unlink the connected
              account.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                if (
                  !(await confirm({
                    title: "Remove single sign-on?",
                    description:
                      "This deletes the provider settings and unlinks the connected account. Password and passkey sign-in still work.",
                    action: "Remove single sign-on",
                  }))
                )
                  return;
                await api("account-sso", { method: "DELETE" });
                apply({
                  configured: false,
                  enabled: false,
                  displayName: "Pocket ID",
                  issuer: "",
                  clientId: "",
                  hasClientSecret: false,
                  scopes: ["openid", "profile", "email"],
                  redirectUri: data.redirectUri,
                  revision: 0,
                  linked: false,
                });
                setMessage("Single sign-on removed.");
                notify.success("Single sign-on removed.");
              })
            }
          >
            Remove single sign-on
          </Button>
        </div>
      )}
    </div>
  );
}
