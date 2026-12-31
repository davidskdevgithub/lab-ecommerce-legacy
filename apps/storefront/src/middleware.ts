import { NextResponse, type NextRequest } from "next/server";
import {
  EXP_ACTIVE_HEADER,
  EXP_COOKIE_MAX_AGE_SECONDS,
  EXP_SID_COOKIE,
  EXP_VARIANT_COOKIE,
  EXP_VARIANT_HEADER,
  resolveExperimentVariant,
} from "./lib/experiments";

export function middleware(request: NextRequest) {
  const resolution = resolveExperimentVariant({
    expActive: process.env.EXP_ACTIVE,
    expMode: process.env.EXP_MODE,
    headerVariant: request.headers.get(EXP_VARIANT_HEADER),
    cookieVariant: request.cookies.get(EXP_VARIANT_COOKIE)?.value,
    cookieSid: request.cookies.get(EXP_SID_COOKIE)?.value,
    syntheticKeyHeader: request.headers.get("x-synthetic-traffic-key"),
    expectedSyntheticKey: process.env.SYNTHETIC_TRAFFIC_KEY,
    deployEnv: process.env.DEPLOY_ENV,
    nodeEnv: process.env.NODE_ENV,
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(EXP_VARIANT_HEADER, resolution.variant);
  requestHeaders.set(EXP_ACTIVE_HEADER, resolution.expActive);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set(EXP_VARIANT_HEADER, resolution.variant);

  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const isSecure =
    request.nextUrl.protocol === "https:" || forwardedProto === "https";

  if (resolution.shouldClearVariantCookie) {
    response.cookies.set(EXP_VARIANT_COOKIE, "", {
      path: "/",
      sameSite: "lax",
      httpOnly: false,
      secure: isSecure,
      maxAge: 0,
    });
  } else if (resolution.shouldSetVariantCookie && resolution.cookieValueToSet) {
    response.cookies.set(EXP_VARIANT_COOKIE, resolution.cookieValueToSet, {
      path: "/",
      sameSite: "lax",
      httpOnly: false,
      secure: isSecure,
      maxAge: EXP_COOKIE_MAX_AGE_SECONDS,
    });
  }

  if (resolution.sidToSet) {
    response.cookies.set(EXP_SID_COOKIE, resolution.sidToSet, {
      path: "/",
      sameSite: "lax",
      httpOnly: false,
      secure: isSecure,
      maxAge: EXP_COOKIE_MAX_AGE_SECONDS,
    });
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|images|api/health).*)",
  ],
};
