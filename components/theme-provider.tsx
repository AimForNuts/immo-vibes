"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import { type ComponentProps } from "react";

export function ThemeProvider({
  children,
  scriptProps,
  ...props
}: ComponentProps<typeof NextThemesProvider>) {
  return (
    <NextThemesProvider
      {...props}
      // The pre-paint theme script lives in the server-rendered <head> in app/layout.tsx.
      // Keep next-themes' script inert so React 19 does not warn when this provider mounts on the client.
      scriptProps={{ ...scriptProps, type: "text/plain" }}
    >
      {children}
    </NextThemesProvider>
  );
}
