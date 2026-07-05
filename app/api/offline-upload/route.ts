import { NextRequest } from "next/server";
import { isAuthResponse, requireOrgContext, requirePermission } from "@/lib/auth/permissions";
import { processOfflinePdf, type OfflineProgressEvent } from "@/lib/services/offline-processing.service";

export const runtime = "nodejs";
export const maxDuration = 120;

const encoder = new TextEncoder();
const MAX_SIZE = 50 * 1024 * 1024;

function encodeEvent(event: OfflineProgressEvent): Uint8Array {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

export async function POST(req: NextRequest) {
  const principal = await requirePermission(req, "documents.upload");
  if (isAuthResponse(principal)) return principal;
  const orgError = requireOrgContext(principal);
  if (orgError) return orgError;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return new Response(JSON.stringify({ error: "Request must be multipart/form-data" }), { status: 400 });
  }

  const file = form.get("file");
  if (!file || !(file instanceof File)) {
    return new Response(JSON.stringify({ error: "Field \"file\" is required" }), { status: 400 });
  }
  if (file.size === 0) {
    return new Response(JSON.stringify({ error: "File is empty" }), { status: 400 });
  }
  if (file.size > MAX_SIZE) {
    return new Response(JSON.stringify({ error: "PDF exceeds the 50 MB limit" }), { status: 400 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: OfflineProgressEvent) => controller.enqueue(encodeEvent(event));
      try {
        await processOfflinePdf(
          {
            fileName: file.name,
            mimeType: file.type || "application/pdf",
            buffer,
            principal,
            signal: req.signal,
          },
          emit
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Suraksha-Offline-Processing": "deterministic",
    },
  });
}
