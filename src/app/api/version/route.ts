import { APP_VERSION } from "@/lib/app-version";

export const dynamic = "force-static";

export function GET() {
  return Response.json({ version: APP_VERSION });
}
