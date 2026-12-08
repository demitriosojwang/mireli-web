"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export function RouteTimetableNav() {
  const pathname = usePathname();
  const tabs = [
    { href: "/admin/routes", label: "Routes & stages" },
    { href: "/admin/timetable", label: "Train timetable" },
  ];

  return <nav aria-label="Routes and timetable" className="flex w-fit gap-1 rounded-lg border bg-muted p-1">
    {tabs.map((tab) => {
      const active = pathname === tab.href;
      return <Link key={tab.href} href={tab.href} aria-current={active ? "page" : undefined}
        className={cn("rounded-md px-3 py-2 text-sm font-medium transition-colors", active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
        {tab.label}
      </Link>;
    })}
  </nav>;
}
