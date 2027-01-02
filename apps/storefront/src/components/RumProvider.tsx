"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { initRum, onRouteNavigation } from "../lib/rum/client";

export default function RumProvider(): null {
  const pathname = usePathname();

  useEffect(() => {
    initRum();
  }, []);

  useEffect(() => {
    onRouteNavigation(pathname || "/");
  }, [pathname]);

  return null;
}
