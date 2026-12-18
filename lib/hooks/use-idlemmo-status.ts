"use client";

import { useEffect, useState } from "react";
import { idleMmoQueue } from "@/lib/idlemmo-queue";

export function useIdleMmoStatus(token: string | null | undefined) {
  const [status, setStatus] = useState(() => idleMmoQueue.getStatus());
  const [now, setNow] = useState(0);
  useEffect(() => idleMmoQueue.subscribe(setStatus), []);
  useEffect(() => {
    let cancelled = false;
    if (!token) { idleMmoQueue.setApiKey(null); return; }
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)).then((digest) => {
      const keyId = Array.from(new Uint8Array(digest.slice(0, 12)))
        .map((byte) => byte.toString(16).padStart(2, "0")).join("");
      if (!cancelled) idleMmoQueue.setApiKey(keyId);
    });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (!status.keyId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    const poll = async () => {
      controller = new AbortController();
      await idleMmoQueue.refreshSharedStatus(AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
      if (!stopped) timer = setTimeout(poll, 3000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); controller?.abort(); };
  }, [status.keyId]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return { status, now, cancel: () => idleMmoQueue.cancelAll() };
}
