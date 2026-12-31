import { NextResponse } from "next/server";
import {
  EXP_VARIANT_HEADER,
  normalizeExpActive,
  normalizeExpVariant,
} from "../../../lib/experiments";
import { ingestRumBatch } from "../../../lib/rum/server/ingest";
import {
  allowRumIp,
  extractClientIp,
  isAuthorizedSyntheticRequest,
} from "../../../lib/rum/server/rateLimit";

export const runtime = "nodejs";

const MAX_BODY_BYTES = 16 * 1024;
const MAX_ITEMS_PER_BATCH = 50;

export async function POST(request) {
  const isSynthetic = isAuthorizedSyntheticRequest(request);
  if (!isSynthetic && !allowRumIp(extractClientIp(request))) {
    return NextResponse.json({ error: "rate_limit_exceeded" }, { status: 429 });
  }

  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (body && Array.isArray(body.items) && body.items.length > 0) {
    const trafficType = isSynthetic ? "synthetic" : "real";
    const expActive = normalizeExpActive(process.env.EXP_ACTIVE);
    const expVariant = normalizeExpVariant(request.headers.get(EXP_VARIANT_HEADER));
    await ingestRumBatch(body.items.slice(0, MAX_ITEMS_PER_BATCH), trafficType, {
      expActive,
      expVariant,
    });
  }

  return new NextResponse(null, { status: 204 });
}
