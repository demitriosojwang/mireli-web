'use client';

import React, { useMemo } from 'react';
import { motion } from 'framer-motion';
import { TERMINUS_GPS } from '@/lib/feeder/reference';
import { useFeederStore } from '@/store/feeder-store';
import type { Stage, Cab } from '@/lib/feeder/types';
import { getLikoniFerryStatus } from '@/lib/feeder/traffic';
import {
  Train as TrainIcon,
  MapPin,
  Car,
  Navigation,
  Anchor,
  Clock,
  Radio,
  Users,
  AlertTriangle,
} from 'lucide-react';
import { cn } from '@/lib/utils';

// Calibrated Map Projection (Lat/Lng -> SVG coordinates [0..400 x 0..480])
// Covers Mombasa coastal corridor from Diani (-4.28) up to Mtwapa/Malindi (-3.94)
// and Longitude from Miritini/Kombani (39.52) to Bamburi/Mtwapa (39.75)
const MIN_LAT = -4.30;
const MAX_LAT = -3.92;
const MIN_LNG = 39.50;
const MAX_LNG = 39.76;

function project(lat: number, lng: number): { x: number; y: number } {
  // Normalize to 0..1
  const normX = (lng - MIN_LNG) / (MAX_LNG - MIN_LNG);
  const normY = (MAX_LAT - lat) / (MAX_LAT - MIN_LAT); // Invert Y for SVG coordinates
  return {
    x: Math.round(normX * 360 + 20),
    y: Math.round(normY * 440 + 20),
  };
}

interface CoastalMapProps {
  selectedStageId?: string | null;
  onSelectStage?: (stageId: string) => void;
  activeCab?: Cab | null;
  vehiclePosition?: { lat: number; lng: number; heading?: number; progress?: number };
  waitingCounts?: Record<string, number>;
  showFerryBanner?: boolean;
  className?: string;
  height?: string;
}

export function CoastalMap({
  selectedStageId,
  onSelectStage,
  activeCab,
  vehiclePosition,
  waitingCounts = {},
  showFerryBanner = true,
  className,
  height = 'h-72',
}: CoastalMapProps) {
  const stages = useFeederStore(s => s.stages);
  const terminusPos = project(TERMINUS_GPS.lat, TERMINUS_GPS.lng);
  const ferryStatus = useMemo(() => getLikoniFerryStatus(), []);

  // Projected coordinates for all stages
  const projectedStages = useMemo(() => {
    return stages.map(s => ({
      ...s,
      pos: project(s.lat, s.lng),
    }));
  }, [stages]);

  // Selected stage coordinates
  const selectedStage = projectedStages.find(s => s.id === selectedStageId);

  // Projected vehicle position (interpolated or live)
  const cabPos = useMemo(() => {
    if (!vehiclePosition) return null;
    return project(vehiclePosition.lat, vehiclePosition.lng);
  }, [vehiclePosition]);

  return (
    <div className={cn('relative rounded-2xl overflow-hidden border border-border/80 bg-[#0B1D35]/5 shadow-inner', height, className)}>
      {/* Top Floating Live Status Bar */}
      <div className="absolute top-2.5 left-2.5 right-2.5 z-10 flex items-center justify-between pointer-events-none">
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-background/90 backdrop-blur-md border shadow-sm pointer-events-auto">
          <Radio className="w-3 h-3 text-accent msafiri-live-dot" />
          <span className="text-[10px] font-semibold tracking-wide">MOMBASA SGR CORRIDOR</span>
        </div>

        {showFerryBanner && (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50/90 dark:bg-amber-950/80 backdrop-blur-md border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-[10px] font-medium shadow-sm pointer-events-auto">
            <Anchor className="w-3 h-3 text-amber-600" />
            <span>Ferry: ~{ferryStatus.waitMinutes}m queue</span>
          </div>
        )}
      </div>

      {/* Interactive SVG Vector Map Canvas */}
      <svg className="w-full h-full" viewBox="0 0 400 480" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="oceanGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#1E3A8A" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#0B1D35" stopOpacity="0.16" />
          </linearGradient>

          <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>
        </defs>

        {/* Indian Ocean & Channels Water Backdrop */}
        <rect width="400" height="480" fill="url(#oceanGrad)" />

        {/* Coastal Land Contours (Simulated vector geography) */}
        {/* Mombasa Mainland West (Miritini / Changamwe / Airport corridor) */}
        <path
          d="M 10 10 L 220 10 L 210 180 L 170 230 L 120 280 L 80 340 L 10 380 Z"
          className="fill-background/70 stroke-border/40"
          strokeWidth="1.5"
        />

        {/* Mombasa Island (Central hub between Tudor Creek and Kilindini) */}
        <path
          d="M 185 220 L 245 210 L 260 255 L 215 285 L 180 260 Z"
          className="fill-background/85 stroke-border/60"
          strokeWidth="1.5"
        />

        {/* North Coast (Nyali, Bamburi, Mtwapa, Malindi) */}
        <path
          d="M 235 10 L 390 10 L 390 280 L 320 280 L 265 220 L 240 180 Z"
          className="fill-background/75 stroke-border/40"
          strokeWidth="1.5"
        />

        {/* South Coast (Likoni, Kombani, Ukunda / Diani) */}
        <path
          d="M 10 390 L 110 350 L 180 300 L 220 310 L 210 470 L 10 470 Z"
          className="fill-background/80 stroke-border/50"
          strokeWidth="1.5"
        />

        {/* Likoni Ferry Crossing Channel Indicator */}
        <line
          x1="210" y1="285" x2="195" y2="305"
          stroke="#F59E0B"
          strokeWidth="2.5"
          strokeDasharray="3 3"
          className="animate-pulse"
        />
        <text x="220" y="300" className="text-[8px] fill-amber-700 font-semibold select-none">
          Likoni Ferry
        </text>

        {/* Nyali Bridge Crossing Indicator */}
        <line
          x1="250" y1="215" x2="265" y2="210"
          stroke="#0B1D35"
          strokeWidth="3"
          strokeLinecap="round"
        />

        {/* Route Polylines to Miritini Terminus */}
        {/* South Coast Arterial Route (Diani -> Likoni -> Causeway -> Miritini) */}
        <path
          d="M 180 440 L 140 380 L 195 305 L 210 285 L 185 240 L 145 160 L 115 130"
          fill="none"
          stroke="oklch(0.28 0.07 258)"
          strokeWidth="2.5"
          strokeDasharray="4 3"
          strokeOpacity="0.4"
        />

        {/* North Coast Arterial Route (Mtwapa -> Bamburi -> Nyali Bridge -> Causeway -> Miritini) */}
        <path
          d="M 330 100 L 305 160 L 280 200 L 250 215 L 185 240 L 145 160 L 115 130"
          fill="none"
          stroke="oklch(0.67 0.19 42)"
          strokeWidth="2.5"
          strokeDasharray="4 3"
          strokeOpacity="0.4"
        />

        {/* Highlighted Active Route Polyline if stage selected */}
        {selectedStage && (
          <path
            d={`M ${selectedStage.pos.x} ${selectedStage.pos.y} Q 180 220, ${terminusPos.x} ${terminusPos.y}`}
            fill="none"
            stroke="oklch(0.67 0.19 42)"
            strokeWidth="3.5"
            strokeLinecap="round"
            filter="url(#glow)"
            className="animate-pulse"
          />
        )}

        {/* SGR Mombasa Terminus (Miritini) Landmark */}
        <g transform={`translate(${terminusPos.x}, ${terminusPos.y})`}>
          <circle r="16" className="fill-primary/20 animate-ping" />
          <circle r="12" className="fill-primary stroke-background" strokeWidth="2.5" />
          <foreignObject x="-7" y="-7" width="14" height="14">
            <TrainIcon className="w-3.5 h-3.5 text-primary-foreground" />
          </foreignObject>
          <text
            x="18"
            y="4"
            className="text-[9px] font-extrabold fill-foreground tracking-tight select-none drop-shadow-sm"
          >
            SGR Miritini Terminus
          </text>
        </g>

        {/* Stage Markers */}
        {projectedStages.map(stage => {
          const isSelected = selectedStageId === stage.id;
          const waiting = waitingCounts[stage.id] || 0;

          return (
            <g
              key={stage.id}
              transform={`translate(${stage.pos.x}, ${stage.pos.y})`}
              className="cursor-pointer group"
              onClick={() => onSelectStage?.(stage.id)}
            >
              {/* Outer pulsing ring if selected */}
              {isSelected && (
                <circle r="14" className="fill-accent/25 stroke-accent animate-ping" strokeWidth="1" />
              )}

              {/* Pin Base */}
              <circle
                r={isSelected ? '9' : '6'}
                className={cn(
                  'transition-all duration-200 stroke-background',
                  isSelected
                    ? 'fill-accent stroke-2 shadow-lg'
                    : 'fill-primary/80 group-hover:fill-accent group-hover:scale-125 stroke-1',
                )}
              />

              {/* Waiting Passenger Queue Badge */}
              {waiting > 0 && (
                <g transform="translate(6, -8)">
                  <circle r="6" className="fill-amber-500 stroke-background" strokeWidth="1" />
                  <text
                    x="0"
                    y="2.5"
                    textAnchor="middle"
                    className="text-[7px] font-bold fill-white select-none"
                  >
                    {waiting}
                  </text>
                </g>
              )}

              {/* Stage Name Label */}
              <text
                x="10"
                y="3"
                className={cn(
                  'text-[8px] select-none font-medium transition-colors',
                  isSelected
                    ? 'font-bold fill-foreground text-[9px]'
                    : 'fill-muted-foreground group-hover:fill-foreground',
                )}
              >
                {stage.name.split(' (')[0]}
              </text>
            </g>
          );
        })}

        {/* Live Moving Cab Marker */}
        {cabPos && (
          <g
            transform={`translate(${cabPos.x}, ${cabPos.y})`}
            className="transition-all duration-1000 ease-linear"
          >
            <circle r="14" className="fill-accent/30 animate-ping" />
            <circle r="10" className="fill-accent stroke-white shadow-xl" strokeWidth="2" />
            <foreignObject
              x="-5"
              y="-5"
              width="10"
              height="10"
              style={{
                transform: `rotate(${vehiclePosition?.heading || 0}deg)`,
                transformOrigin: 'center',
              }}
            >
              <Navigation className="w-2.5 h-2.5 text-white fill-white" />
            </foreignObject>
          </g>
        )}
      </svg>

      {/* Bottom Floating Legend / Indicator */}
      <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-[9px] text-muted-foreground bg-background/85 backdrop-blur-md px-3 py-1.5 rounded-xl border">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-primary" /> Miritini Terminus
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-accent" /> Coastal Stages
          </span>
        </div>
        <span className="font-medium text-foreground">Tap stage to select</span>
      </div>
    </div>
  );
}
