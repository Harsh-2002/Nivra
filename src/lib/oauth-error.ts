export type OAuthErrorMessage = {
  title: string;
  description: string;
};

const messages: Readonly<Record<string, OAuthErrorMessage>> = {
  access_denied: {
    title: "Access was not granted",
    description: "You can start the connection again from your MCP client.",
  },
  account_not_linked: {
    title: "This account isn’t linked",
    description:
      "Sign in with your password or passkey, then link single sign-on in Settings → Account.",
  },
  client_disabled: {
    title: "This connection is no longer available",
    description: "Start a new connection from your MCP client.",
  },
  email_not_found: {
    title: "No email address was shared",
    description:
      "Your provider did not share an email address required to sign in. Try again or use your password or passkey.",
  },
  invalid_callback_request: {
    title: "The sign-in response was invalid",
    description: "Start signing in again from the beginning.",
  },
  invalid_client: {
    title: "Couldn’t verify this client registration",
    description: "Restart the connection from your MCP client.",
  },
  invalid_redirect: {
    title: "This client’s return address could not be verified",
    description: "Check the MCP client configuration and try again.",
  },
  invalid_request: {
    title: "The connection request is incomplete",
    description: "Restart the connection from your MCP client.",
  },
  invalid_scope: {
    title: "This client requested unavailable access",
    description: "Review its access settings and start the connection again.",
  },
  oauth_provider_not_found: {
    title: "Single sign-on isn’t configured",
    description:
      "The OpenID Connect provider is not set up for this instance. Use your password or passkey instead.",
  },
  provider_not_found: {
    title: "Single sign-on isn’t available",
    description:
      "The OpenID Connect provider is not set up for this instance. Use your password or passkey instead.",
  },
  server_error: {
    title: "Nivra could not complete this connection",
    description: "Try again from your MCP client in a moment.",
  },
  signup_disabled: {
    title: "Account creation is disabled",
    description: "Sign in with your existing Nivra account instead.",
  },
  state_mismatch: {
    title: "This sign-in request expired",
    description: "Start signing in again from the beginning.",
  },
  temporarily_unavailable: {
    title: "Nivra is temporarily unavailable",
    description: "Try again from your MCP client in a moment.",
  },
  unable_to_get_user_info: {
    title: "Profile information wasn’t available",
    description:
      "Your provider did not share the profile needed to sign in. Try again or use your password or passkey.",
  },
  unauthorized_client: {
    title: "This client cannot use this connection method",
    description: "Update the MCP client and start the connection again.",
  },
  unsupported_response_type: {
    title: "This client requested an unsupported response",
    description: "Update the MCP client and start the connection again.",
  },
};

const fallback: OAuthErrorMessage = {
  title: "This connection could not continue",
  description: "Start a new connection from your MCP client.",
};

export function oauthErrorMessage(code: unknown): OAuthErrorMessage {
  return typeof code === "string" && Object.hasOwn(messages, code)
    ? messages[code]
    : fallback;
}
