"use client";

import { Activity } from "lucide-react";
import { useIdleMmoStatus } from "@/lib/hooks/use-idlemmo-status";

export function IdleMmoRateLimitIndicator({ token }: { token: string | null | undefined }) {
  const { status, now, cancel } = useIdleMmoStatus(token);
  if (!token) return null;
  const shared = status.shared;
  const until = Math.max(shared?.blockedUntil ?? 0, status.throttled ? status.resetAt * 1000 + 500 : 0);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  const waiting = seconds > 0 && now > 0;
  const label = status.statusError ? "API status unavailable" : waiting ? `API key paused - ${seconds}s` :
    shared?.active ? "API key working" : "API key ready";
  return (
    <div className="fixed bottom-2 left-1/2 z-40 w-max max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-md border border-border/70 bg-background/95 px-3 py-2 shadow-sm backdrop-blur">
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] font-mono text-muted-foreground">
        <Activity aria-hidden="true" className={`size-3 ${waiting || status.statusError ? "text-amber-500" : "text-primary/70"}`} />
        <span role="status" className={waiting ? "text-amber-500" : "text-foreground"}>{label}</span>
        <span>Remaining {(shared ? shared.remaining : status.remaining) ?? "?"}</span>
        <span>Shared queue {shared?.waiting ?? "?"}</span>
        <span>This tab {status.queueSize}{status.throttled ? " waiting" : " queued"}</span>
        <button type="button" onClick={cancel} className="rounded border border-border px-2 py-0.5 text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
          Cancel this tab
        </button>
      </div>
      <p className="mt-1 max-w-lg text-center text-[11px] text-muted-foreground" aria-live="polite">
        {status.statusError ? "Cannot read shared request activity. Retrying status automatically." : status.message ??
          (waiting ? "All tabs and sync jobs using this key share this cooldown." : "Quota shared across tabs, pages and sync jobs.")}
      </p>
    </div>
  );
}
