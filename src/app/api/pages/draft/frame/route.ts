import { maxPageBytes, pageHtml } from "@/lib/pages";
import { auth } from "@/lib/server/auth";
import { checkOrigin, HttpError, readLimited } from "@/lib/server/http";
import { installationExists } from "@/lib/server/installation";
import { assertPageFrameRequest, frameResponse } from "@/lib/server/pages";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertPageFrameRequest(request);
    checkOrigin(request);
    if (
      !installationExists() ||
      request.headers.has("authorization") ||
      !(await auth(request).api.getSession({ headers: request.headers }))
    )
      throw new HttpError(401, "Sign in again to run this preview.");

    if (request.headers.get("content-type")?.split(";")[0] !== "text/plain")
      throw new HttpError(400, "Run this preview from the Page editor.");
    // A JSON string in a plain-text form preserves source line endings.
    const body = new TextDecoder().decode(
      await readLimited(request, 6 * maxPageBytes + 16),
    );
    if (!body.startsWith("source="))
      throw new HttpError(400, "Run this preview from the Page editor.");
    const parsed = pageHtml.safeParse(JSON.parse(body.slice(7)));
    if (!parsed.success)
      throw new HttpError(400, "Enter up to 1 MiB of HTML to run the preview.");
    return frameResponse(request, parsed.data);
  } catch (error) {
    const failure =
      error instanceof HttpError
        ? error
        : new HttpError(400, "The preview couldn’t run. Try again.");
    return new Response(failure.message, {
      status: failure.status,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
      },
    });
  }
}
