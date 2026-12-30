"use client";

import { useEffect, useState } from "react";
import { idleMmoQueue } from "@/lib/idlemmo-queue";

export function useIdleMmoStatus(keyId: string | null | undefined) {
  const [status, setStatus] = useState(() => idleMmoQueue.getStatus());
  const [now, setNow] = useState(0);
  useEffect(() => idleMmoQueue.subscribe(setStatus), []);
  useEffect(() => {
    // SEC-M01: the browser only receives the server-computed key fingerprint.
    idleMmoQueue.setApiKey(keyId ?? null);
  }, [keyId]);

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
