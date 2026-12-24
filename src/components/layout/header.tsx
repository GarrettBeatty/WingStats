"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";

const navigation = [
  { name: "Dashboard", href: "/dashboard" },
  { name: "Games", href: "/games" },
  { name: "Players", href: "/players" },
  { name: "Leaderboard", href: "/leaderboard" },
  { name: "Head-to-Head", href: "/h2h" },
  { name: "Odds", href: "/odds" },
  { name: "Seeds", href: "/bets" },
  { name: "Wrapped", href: "/wrapped" },
];

export function Header() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container flex h-14 items-center px-6 md:px-8 lg:px-12">
        <div className="mr-4 flex min-w-0">
          <Link href="/" className="mr-6 flex items-center space-x-2">
            <span className="text-xl font-bold">WingStats</span>
          </Link>
          <nav className="flex items-center space-x-6 overflow-x-auto whitespace-nowrap text-sm font-medium">
            {navigation.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`transition-colors hover:text-foreground/80 ${
                  pathname === item.href || pathname.startsWith(`${item.href}/`)
                    ? "text-foreground"
                    : "text-foreground/60"
                }`}
              >
                {item.name}
              </Link>
            ))}
          </nav>
        </div>
        <div className="flex flex-1 items-center justify-end">
          <Link href="/games/new">
            <Button size="sm">Add Game</Button>
          </Link>
        </div>
      </div>
    </header>
  );
}
