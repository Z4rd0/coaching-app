import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Firebase Auth uses client-side tokens; we protect routes via the (app) layout.
// The middleware here handles only the /auth redirect for already-authenticated
// users (detected via a cookie set by the client after login).
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const authCookie = request.cookies.get("coach-auth");

  // Authenticated users skip the public homepage and /auth and go to the app.
  // The (app) layout then routes athletes / users without a role where they belong.
  if (authCookie && (pathname === "/auth" || pathname === "/")) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/auth", "/((?!api|_next/static|_next/image|favicon.ico|manifest.json|sw.js|icons).*)"],
};
