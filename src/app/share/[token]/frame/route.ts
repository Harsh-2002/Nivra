import { HttpError, response } from "@/lib/server/http";
import { frameResponse, publicPage } from "@/lib/server/pages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const page = publicPage((await params).token);
    if (!page) throw new HttpError(404, "This published page was not found.");
    return frameResponse(request, page.html);
  } catch (error) {
    return error instanceof HttpError
      ? response({ error: error.message }, error.status)
      : response({ error: "The page could not be opened." }, 503);
  }
}
