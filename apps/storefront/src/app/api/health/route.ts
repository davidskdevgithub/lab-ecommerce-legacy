import { NextResponse } from "next/server";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    status: "ok",
    service: "lab-ecommerce-legacy-storefront",
    version: "0.1.0",
  });
}
