"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Swords, Settings, Skull, Sword, Shield } from "lucide-react";
import { useSession } from "@/lib/auth-client";
import { useTranslations } from "next-intl";
import { ThemeToggle } from "@/components/theme-toggle";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { SignOutButton } from "@/components/sign-out-button";
import { CharactersNav } from "@/components/characters-nav";
import { EconomyNav } from "@/components/economy-nav";
import { AdminNav } from "@/components/admin-nav";
import { IdleMmoRateLimitIndicator } from "@/components/idlemmo-rate-limit-indicator";
import { cn } from "@/lib/utils";

type NavItem = {
  href: string;
  label: string;
  icon: React.ElementType;
};

function NavLink({ href, label, icon: Icon, active }: NavItem & { active: boolean }) {
  return (
    <Link
      href={href}
      className={cn(
        "flex items-center gap-2.5 px-3 py-2 rounded-md text-sm transition-colors",
        active
          ? "bg-primary/10 text-primary font-medium"
          : "text-muted-foreground hover:text-foreground hover:bg-accent"
      )}
    >
      <Icon className="size-4 shrink-0" />
      {label}
    </Link>
  );
}

export function DashboardShell({
  children,
  idlemmoKeyId,
}: {
  children: React.ReactNode;
  idlemmoKeyId: string | null;
}) {
  const pathname = usePathname();
  const { data: session } = useSession();
  const t = useTranslations("nav");
  const isAdmin = session?.user?.role === "admin";

  const navItems: NavItem[] = [
    { href: "/dashboard",          label: t("overview"),  icon: LayoutDashboard },
    { href: "/dashboard/gear",     label: t("gear"),      icon: Swords },
    { href: "/dashboard/dungeons", label: t("dungeons"),  icon: Skull },
    { href: "/dashboard/combat",   label: t("combat"),    icon: Sword },
    { href: "/dashboard/guild",    label: t("guild"),     icon: Shield },
  ];

  return (
    <div className="min-h-screen flex">
      {/* Sidebar */}
      <aside className="w-52 shrink-0 border-r border-border flex flex-col">
        <div className="h-14 flex items-center px-4 border-b border-border">
          {/* Logo always goes to landing page */}
          <Link href="/">
            <Image
              src="/images/logo.png"
              alt="ImmoWeb Suite"
              width={160}
              height={40}
              className="object-contain"
              priority
            />
          </Link>
        </div>

        <nav className="flex-1 px-2 py-4 flex flex-col gap-1">
          <NavLink key={navItems[0].href} {...navItems[0]} active={pathname === navItems[0].href} />

          {/* Characters with expandable sub-nav */}
          <CharactersNav hasToken={idlemmoKeyId !== null} />

          {navItems.slice(1).map((item) => (
            <NavLink key={item.href} {...item} active={pathname === item.href} />
          ))}

          {/* Economy section with Market + Investments sub-nav */}
          <EconomyNav />

          {isAdmin && <AdminNav />}
        </nav>
      </aside>

      {/* Right column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top bar — same controls as landing page for consistency */}
        <header className="h-14 border-b border-border flex items-center justify-end px-4 gap-1 shrink-0">
          <Link
            href="/dashboard/settings"
            title={t("settings")}
            className={cn(
              "inline-flex items-center justify-center size-9 rounded-md transition-colors",
              pathname === "/dashboard/settings"
                ? "text-foreground bg-accent"
                : "text-muted-foreground hover:text-foreground hover:bg-accent"
            )}
          >
            <Settings className="size-4" />
          </Link>
          <LocaleSwitcher />
          <ThemeToggle />
          <SignOutButton />
        </header>

        <main className="flex-1 px-8 py-8">
          {children}
        </main>
        <IdleMmoRateLimitIndicator keyId={idlemmoKeyId} />
      </div>
    </div>
  );
}
