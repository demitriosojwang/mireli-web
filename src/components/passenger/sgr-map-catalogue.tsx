"use client";

import { useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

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

export function SgrMapCatalogue({ stages, routeId, selectedStageId, onRouteChange, onStageSelect, onClose, children }: {
  stages: Stage[];
  routeId: string;
  selectedStageId?: string;
  onRouteChange: (id: string) => void;
  onStageSelect: (id: string) => void;
  onClose?: () => void;
  children: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const routes = Array.from(new Map(stages.map(({ route }) => [route.id, route])).values());
  const query = search.trim().toLocaleLowerCase("en-KE");
  const matches = stages.filter(({ name, route }) => `${name} ${route.name}`.toLocaleLowerCase("en-KE").includes(query));

  return (
    <section aria-label="SGR stages and routes" className="overflow-hidden rounded-2xl border bg-card">
      <header className="space-y-1 border-b px-3 pb-3 pt-1.5 sm:px-4">
        <div className="flex min-h-11 items-center justify-between gap-2">
          <h2 className="text-base font-semibold tracking-tight">SGR map</h2>
          {onClose && <button type="button" aria-label="Done, close map" data-sgr-map-close onClick={onClose} className="min-h-11 px-2 text-sm font-semibold text-primary lg:hidden">
            Done
          </button>}
        </div>
        {routes.length > 0 && (
          <Popover open={searchOpen} onOpenChange={(open) => { setSearchOpen(open); setSearch(""); }}>
            <PopoverAnchor asChild>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.12fr)] gap-2">
                <label className="relative min-w-0">
                  <span className="sr-only">Map route</span>
                  <select
                    value={routeId}
                    onChange={(event) => onRouteChange(event.target.value)}
                    className="block h-11 w-full appearance-none truncate rounded-lg border bg-card pl-2.5 pr-7 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <option value="">All routes</option>
                    {routes.map(({ id, name }) => <option key={id} value={id}>{routeLabel(name)}</option>)}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-2 top-3.5 size-4 text-muted-foreground" aria-hidden />
                </label>
                <PopoverTrigger asChild>
                  <button type="button" className="flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg bg-muted px-2 text-sm font-semibold text-primary hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-primary">
                    <Search className="size-4 shrink-0" aria-hidden /> Find a stage
                  </button>
                </PopoverTrigger>
              </div>
            </PopoverAnchor>
            <PopoverContent
              align="start"
              collisionPadding={16}
              aria-label="Find an SGR stage"
              className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] rounded-xl p-0"
              onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus(); }}
            >
              <Command shouldFilter={false}>
                <CommandInput ref={input} value={search} onValueChange={setSearch} placeholder="Search stage names" aria-label="Search stage names" />
                <CommandList className="max-h-[min(16rem,var(--radix-popover-content-available-height))] overscroll-contain">
                  {!matches.length && <p role="status" className="p-3 text-sm text-muted-foreground">No matching stages.</p>}
                  {routes.map((route) => {
                    const results = matches.filter((stage) => stage.routeId === route.id);
                    if (!results.length) return null;
                    return (
                      <CommandGroup key={route.id} heading={routeLabel(route.name)}>
                        {results.map((stage) => (
                          <CommandItem
                            key={stage.id}
                            value={stage.id}
                            onSelect={() => {
                              onStageSelect(stage.id);
                              setSearchOpen(false);
                              setSearch("");
                            }}
                            className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-2 text-sm"
                          >
                            <span className="min-w-0">
                              <span className="block font-medium">{stage.name}</span>
                              {!stage.mapped && <span className="block text-xs text-muted-foreground">Map pin pending verification</span>}
                            </span>
                            {selectedStageId === stage.id && <Check className="size-4 shrink-0 text-primary" aria-label="Selected stage" />}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    );
                  })}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        )}
      </header>
      {children}
    </section>
  );
}
