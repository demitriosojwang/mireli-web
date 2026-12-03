"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown, MapPin, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Stage = {
  id: string;
  name: string;
  routeId: string;
  route: { id: string; name: string };
  mapped: boolean;
};

function routeLabel(name: string) {
  return name.replace(/^Mombasa Terminus\s*[·↔–—-]\s*/, "");
}

export function SgrMapCatalogue({ stages, routeId, selectedStageId, onRouteChange, onStageSelect, children }: {
  stages: Stage[];
  routeId: string;
  selectedStageId?: string;
  onRouteChange: (id: string) => void;
  onStageSelect: (id: string) => void;
  children: ReactNode;
}) {
  const inputId = useId();
  const [search, setSearch] = useState("");
  const routes = Array.from(new Map(stages.map(({ route }) => [route.id, route])).values());
  const visibleStages = routeId ? stages.filter((stage) => stage.routeId === routeId) : stages;
  const query = search.trim().toLocaleLowerCase("en-KE");
  const matches = visibleStages.filter(({ name, route }) => `${name} ${route.name}`.toLocaleLowerCase("en-KE").includes(query));

  return (
    <section aria-label="SGR stages and routes" className="space-y-2">
      {routes.length > 0 && (
        <label className="flex items-center gap-3 rounded-xl border bg-card px-3 text-sm font-semibold">
          Map route
          <select
            value={routeId}
            onChange={(event) => { setSearch(""); onRouteChange(event.target.value); }}
            className="h-11 min-w-0 flex-1 bg-transparent text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary"
          >
            <option value="">All SGR routes</option>
            {routes.map(({ id, name }) => <option key={id} value={id}>{routeLabel(name)}</option>)}
          </select>
        </label>
      )}
      {children}
      {visibleStages.length > 0 && (
        <details className="group rounded-xl border bg-card px-3">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
            <MapPin className="size-4 text-primary" aria-hidden />
            Browse stages
            <span className="ml-auto text-xs font-normal text-muted-foreground">{visibleStages.length}</span>
            <ChevronDown className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
          </summary>
          <label className="relative block" htmlFor={inputId}>
            <span className="sr-only">Find a stage</span>
            <Search className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" aria-hidden />
            <Input id={inputId} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a stage" className="h-11 pl-9" />
          </label>
          <div className="mt-2 max-h-56 overflow-y-auto overscroll-contain pb-2">
            {matches.length === 0 && <p role="status" className="px-2 py-3 text-sm text-muted-foreground">No matching stages on this map.</p>}
            {matches.map((stage) => (
              <button
                key={stage.id}
                type="button"
                aria-pressed={selectedStageId === stage.id}
                onClick={() => onStageSelect(stage.id)}
                className={cn("grid min-h-11 w-full gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary",
                  selectedStageId === stage.id && "bg-primary/10 font-semibold")}
              >
                <span>{stage.name}</span>
                {(!routeId || !stage.mapped) && (
                  <span className="text-xs text-muted-foreground">
                    {!routeId && routeLabel(stage.route.name)}
                    {!routeId && !stage.mapped && " · "}
                    {!stage.mapped && "Map pin pending verification"}
                  </span>
                )}
              </button>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
