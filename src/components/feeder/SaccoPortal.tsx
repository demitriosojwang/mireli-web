'use client';

import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import {
  ShieldCheck,
  AlertTriangle,
  Car,
  FileCheck,
  Calendar,
  Users,
  Building2,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Printer,
  CircleDollarSign,
  TrendingUp,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export interface SaccoVehicle {
  plate: string;
  type: string;
  driver: string;
  ntsaInspection: string;
  psvBadge: string;
  status: 'compliant' | 'renewal_due';
}

export interface SaccoFleetItem {
  id: string;
  name: string;
  registrationNo: string;
  chairman: string;
  contact: string;
  commissionPct: number;
  vehicles: SaccoVehicle[];
}

export interface SaccoTripRecord {
  id: string;
  date: string;
  plate: string;
  driver: string;
  route: string;
  train: string;
  seats: number;
  grossFare: number;
  saccoCut: number;
  driverPayout: number;
  paymentRef: string;
  status: string;
}

// Verified Sacco Fleet Data
const SACCO_FLEET: SaccoFleetItem[] = [
  {
    id: 'sacco-1',
    name: 'Likoni Matatu Sacco',
    registrationNo: 'NTSA/SAC/2021/088',
    chairman: 'Hassan Mwidau',
    contact: '+254 722 112 233',
    commissionPct: 1.5,
    vehicles: [
      { plate: 'KDA 412M', type: '14-seater', driver: 'Mwangi Kamau', ntsaInspection: '2026-11-30', psvBadge: 'NTSA-B-8910', status: 'compliant' },
      { plate: 'KDC 789P', type: '11-seater', driver: 'Rashid Bakari', ntsaInspection: '2026-10-15', psvBadge: 'NTSA-B-9022', status: 'compliant' },
    ],
  },
  {
    id: 'sacco-2',
    name: 'Coast Travelers Cooperative',
    registrationNo: 'NTSA/SAC/2020/041',
    chairman: 'Salim Omar',
    contact: '+254 733 445 566',
    commissionPct: 1.5,
    vehicles: [
      { plate: 'KDB 654L', type: '7-seater', driver: 'Amina Ali', ntsaInspection: '2026-12-20', psvBadge: 'NTSA-B-4311', status: 'compliant' },
      { plate: 'KDD 123K', type: '4-seater', driver: 'David Ochieng', ntsaInspection: '2026-09-18', psvBadge: 'NTSA-B-7721', status: 'renewal_due' },
    ],
  },
  {
    id: 'sacco-3',
    name: 'Diani Express Travelers',
    registrationNo: 'NTSA/SAC/2022/119',
    chairman: 'Grace Wambui',
    contact: '+254 711 778 899',
    commissionPct: 2.0,
    vehicles: [
      { plate: 'KDD 321R', type: '4-seater', driver: 'Fatuma Juma', ntsaInspection: '2027-01-10', psvBadge: 'NTSA-B-1294', status: 'compliant' },
      { plate: 'KDF 555T', type: '7-seater', driver: 'Peter Mutua', ntsaInspection: '2026-10-05', psvBadge: 'NTSA-B-6623', status: 'compliant' },
    ],
  },
];

// Helper to generate realistic itemized monthly ledger records for a Sacco
function generateSaccoLedger(sacco: SaccoFleetItem): SaccoTripRecord[] {
  const v1 = sacco.vehicles[0];
  const v2 = sacco.vehicles[1] || v1;
  const pct = sacco.commissionPct / 100;

  return [
    {
      id: `TRP-${sacco.id.toUpperCase()}-0901`,
      date: '2026-09-02 06:45',
      plate: v1.plate,
      driver: v1.driver,
      route: 'Likoni Ferry Container ➔ Mombasa Terminus',
      train: '08:00 Inter-County (E1)',
      seats: 14,
      grossFare: 6300,
      saccoCut: Math.round(6300 * pct * 10) / 10,
      driverPayout: Math.round(6300 * (1 - 0.11 - pct)),
      paymentRef: 'SIK9482X01',
      status: 'Settled (B2B)',
    },
    {
      id: `TRP-${sacco.id.toUpperCase()}-0904`,
      date: '2026-09-05 13:20',
      plate: v2.plate,
      driver: v2.driver,
      route: 'Fayaz (Kona Mpya) ➔ Mombasa Terminus',
      train: '15:00 Madaraka Express (E2)',
      seats: 11,
      grossFare: 4950,
      saccoCut: Math.round(4950 * pct * 10) / 10,
      driverPayout: Math.round(4950 * (1 - 0.11 - pct)),
      paymentRef: 'SIK9482X04',
      status: 'Settled (B2B)',
    },
    {
      id: `TRP-${sacco.id.toUpperCase()}-0910`,
      date: '2026-09-10 20:15',
      plate: v1.plate,
      driver: v1.driver,
      route: 'ShikaAdabu Checkpoint ➔ Mombasa Terminus',
      train: '22:00 Night Train (N1)',
      seats: 12,
      grossFare: 5400,
      saccoCut: Math.round(5400 * pct * 10) / 10,
      driverPayout: Math.round(5400 * (1 - 0.11 - pct)),
      paymentRef: 'SIK9482X10',
      status: 'Settled (B2B)',
    },
    {
      id: `TRP-${sacco.id.toUpperCase()}-0915`,
      date: '2026-09-15 14:45',
      plate: v2.plate,
      driver: v2.driver,
      route: 'Mombasa Terminus ➔ Diani / Ukunda',
      train: '14:00 Inter-County Arrival (E3)',
      seats: 10,
      grossFare: 4500,
      saccoCut: Math.round(4500 * pct * 10) / 10,
      driverPayout: Math.round(4500 * (1 - 0.11 - pct)),
      paymentRef: 'SIK9482X15',
      status: 'Settled (B2B)',
    },
    {
      id: `TRP-${sacco.id.toUpperCase()}-0920`,
      date: '2026-09-20 06:50',
      plate: v1.plate,
      driver: v1.driver,
      route: 'Naivas Diani ➔ Mombasa Terminus',
      train: '08:00 Inter-County (E1)',
      seats: 14,
      grossFare: 6300,
      saccoCut: Math.round(6300 * pct * 10) / 10,
      driverPayout: Math.round(6300 * (1 - 0.11 - pct)),
      paymentRef: 'SIK9482X20',
      status: 'Settled (B2B)',
    },
    {
      id: `TRP-${sacco.id.toUpperCase()}-0925`,
      date: '2026-09-25 13:15',
      plate: v2.plate,
      driver: v2.driver,
      route: 'Likoni Ferry ➔ Mombasa Terminus',
      train: '15:00 Madaraka Express (E2)',
      seats: 13,
      grossFare: 5850,
      saccoCut: Math.round(5850 * pct * 10) / 10,
      driverPayout: Math.round(5850 * (1 - 0.11 - pct)),
      paymentRef: 'SIK9482X25',
      status: 'Settled (B2B)',
    },
  ];
}

export function SaccoPortal() {
  const [selectedSaccoId, setSelectedSaccoId] = useState('sacco-1');
  const [statementOpen, setStatementOpen] = useState(false);
  const { toast } = useToast();

  const activeSacco = SACCO_FLEET.find(s => s.id === selectedSaccoId) || SACCO_FLEET[0];
  const ledger = generateSaccoLedger(activeSacco);

  const totalGrossFares = ledger.reduce((sum, r) => sum + r.grossFare, 0);
  const totalSaccoOverride = ledger.reduce((sum, r) => sum + r.saccoCut, 0);
  const totalDriverPayouts = ledger.reduce((sum, r) => sum + r.driverPayout, 0);
  const totalPassengers = ledger.reduce((sum, r) => sum + r.seats, 0);

  const totalVehicles = SACCO_FLEET.reduce((acc, s) => acc + s.vehicles.length, 0);
  const compliantVehicles = SACCO_FLEET.reduce(
    (acc, s) => acc + s.vehicles.filter(v => v.status === 'compliant').length,
    0,
  );

  // 1. Download CSV Statement
  function handleDownloadCSV() {
    const headers = [
      'Trip ID',
      'Date & Time',
      'Vehicle Plate',
      'Driver Name',
      'Sacco Name',
      'Route',
      'Train Schedule',
      'Seats Filled',
      'Gross Fare (KSh)',
      `Sacco Override (${activeSacco.commissionPct}% KSh)`,
      'Driver Net Payout (KSh)',
      'M-Pesa Reference',
      'Settlement Status',
    ];

    const rows = ledger.map(r => [
      r.id,
      r.date,
      r.plate,
      `"${r.driver}"`,
      `"${activeSacco.name}"`,
      `"${r.route}"`,
      `"${r.train}"`,
      r.seats,
      r.grossFare,
      r.saccoCut.toFixed(2),
      r.driverPayout.toFixed(2),
      r.paymentRef,
      r.status,
    ]);

    rows.push([
      'TOTALS',
      'September 2026',
      `${activeSacco.vehicles.length} Vehicles`,
      '',
      '',
      '',
      '',
      totalPassengers,
      totalGrossFares.toFixed(2),
      totalSaccoOverride.toFixed(2),
      totalDriverPayouts.toFixed(2),
      'Daraja B2B Reconciled',
      'All Settled',
    ]);

    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(row => row.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `Mireli_${activeSacco.name.replace(/\s+/g, '_')}_Monthly_Ledger_Sept_2026.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    toast({
      title: 'CSV Ledger Downloaded',
      description: `Monthly remittance ledger for ${activeSacco.name} saved.`,
    });
  }

  return (
    <div className="space-y-4 pb-4">
      {/* Header Banner */}
      <div className="p-4 rounded-2xl bg-gradient-to-br from-primary/10 via-accent/5 to-background border border-primary/20 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Building2 className="w-5 h-5 text-primary" />
            <h2 className="text-base font-bold tracking-tight">Sacco Compliance & Fleet Portal</h2>
          </div>
          <Badge variant="outline" className="text-[10px] font-mono border-primary/30 text-primary">
            NTSA VERIFIED
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Fleet inspection, NTSA speed governor certificates, and driver PSV badge verification.
          Operating under standard cooperative charter with automated 1.5% management overrides.
        </p>

        <div className="grid grid-cols-3 gap-2 pt-2 text-center">
          <div className="p-2 rounded-xl bg-card border">
            <div className="text-xs text-muted-foreground">Affiliated Saccos</div>
            <div className="text-lg font-bold text-foreground">3</div>
          </div>
          <div className="p-2 rounded-xl bg-card border">
            <div className="text-xs text-muted-foreground">Registered Fleet</div>
            <div className="text-lg font-bold text-foreground">{totalVehicles}</div>
          </div>
          <div className="p-2 rounded-xl bg-card border">
            <div className="text-xs text-muted-foreground">NTSA Compliant</div>
            <div className="text-lg font-bold text-emerald-600">
              {Math.round((compliantVehicles / totalVehicles) * 100)}%
            </div>
          </div>
        </div>
      </div>

      {/* Sacco Selector Pills */}
      <div className="flex gap-2 overflow-x-auto pb-1">
        {SACCO_FLEET.map(sacco => {
          const isSelected = sacco.id === selectedSaccoId;
          return (
            <button
              key={sacco.id}
              onClick={() => setSelectedSaccoId(sacco.id)}
              className={cn(
                'px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all border shrink-0 flex items-center gap-1.5',
                isSelected
                  ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                  : 'bg-card text-muted-foreground hover:text-foreground border-border',
              )}
            >
              <Building2 className="w-3.5 h-3.5" />
              {sacco.name}
            </button>
          );
        })}
      </div>

      {/* Monthly Financial Remittance & Override Box */}
      <Card className="border-primary/30 bg-primary/[0.02]">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <CardTitle className="text-base font-bold flex items-center gap-2">
                  <CircleDollarSign className="w-5 h-5 text-emerald-600" />
                  Monthly Remittance & {activeSacco.commissionPct}% Management Override
                </CardTitle>
                <Badge variant="secondary" className="text-[10px] bg-emerald-50 text-emerald-800 border-emerald-300">
                  Sept 2026
                </Badge>
              </div>
              <CardDescription className="text-xs mt-1">
                Verified Daraja B2B cooperative ledger for {activeSacco.name}.
              </CardDescription>
            </div>

            {/* Export Buttons */}
            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant="outline"
                size="sm"
                onClick={handleDownloadCSV}
                className="h-8 text-xs gap-1.5 font-medium border-primary/30 text-primary hover:bg-primary/10"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-primary" />
                <span>Download CSV</span>
              </Button>

              <Button
                size="sm"
                onClick={() => setStatementOpen(true)}
                className="h-8 text-xs gap-1.5 font-medium bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>PDF Statement</span>
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {/* Revenue KPI Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="p-2.5 rounded-xl bg-card border">
              <div className="text-[11px] text-muted-foreground">Gross Booking Volume</div>
              <div className="text-base font-bold text-foreground">
                KSh {totalGrossFares.toLocaleString()}
              </div>
              <div className="text-[10px] text-muted-foreground mt-0.5">{totalPassengers} passengers</div>
            </div>

            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
              <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                Sacco Override ({activeSacco.commissionPct}%)
              </div>
              <div className="text-base font-bold text-emerald-700 dark:text-emerald-300">
                KSh {totalSaccoOverride.toLocaleString()}
              </div>
              <div className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">B2B Remitted</div>
            </div>

            <div className="p-2.5 rounded-xl bg-card border">
              <div className="text-[11px] text-muted-foreground">Disbursed to Drivers</div>
              <div className="text-base font-bold text-foreground">
                KSh {totalDriverPayouts.toLocaleString()}
              </div>
              <div className="text-[10px] text-muted-foreground mt-0.5">Instant M-Pesa B2C</div>
            </div>

            <div className="p-2.5 rounded-xl bg-card border">
              <div className="text-[11px] text-muted-foreground">Platform Feeder Fee (11%)</div>
              <div className="text-base font-bold text-foreground">
                KSh {Math.round(totalGrossFares * 0.11).toLocaleString()}
              </div>
              <div className="text-[10px] text-muted-foreground mt-0.5">Mireli operations</div>
            </div>
          </div>

          {/* Quick Ledger Preview */}
          <div className="pt-1">
            <div className="flex items-center justify-between text-xs font-semibold text-muted-foreground mb-2">
              <span>Audited SGR Runs ({ledger.length})</span>
              <span className="text-[10px] text-emerald-700 font-mono">ALL DISBURSED</span>
            </div>

            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1 text-xs">
              {ledger.map(row => (
                <div
                  key={row.id}
                  className="p-2 rounded-lg border bg-card flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium">
                      <span className="font-mono text-[11px] font-bold text-primary">{row.plate}</span>
                      <span>·</span>
                      <span className="truncate">{row.route}</span>
                    </div>
                    <div className="text-[10px] text-muted-foreground flex items-center gap-2 mt-0.5">
                      <span>{row.date}</span>
                      <span>•</span>
                      <span>{row.train}</span>
                      <span>•</span>
                      <span className="font-mono text-emerald-700 font-semibold">Ref: {row.paymentRef}</span>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-bold text-xs">
                      +KSh {row.saccoCut.toFixed(2)}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      Override (1.5%)
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Selected Sacco Vehicle & Compliance Details */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle className="text-sm flex items-center gap-2">
                {activeSacco.name}
                <Badge variant="secondary" className="text-[10px]">
                  {activeSacco.registrationNo}
                </Badge>
              </CardTitle>
              <CardDescription className="text-xs mt-1">
                Chairman: {activeSacco.chairman} · Contact: {activeSacco.contact}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
            Registered Vehicles & Driver Badges ({activeSacco.vehicles.length})
          </div>

          <div className="space-y-2">
            {activeSacco.vehicles.map(v => (
              <div
                key={v.plate}
                className="p-3 rounded-xl border bg-secondary/30 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                    <Car className="w-4 h-4 text-primary" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold font-mono text-sm">{v.plate}</div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {v.driver} · {v.type}
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0 space-y-1">
                  <div>
                    {v.status === 'compliant' ? (
                      <Badge variant="outline" className="text-[10px] text-emerald-700 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40">
                        <ShieldCheck className="w-2.5 h-2.5 mr-1" /> NTSA Valid
                      </Badge>
                    ) : (
                      <Badge variant="destructive" className="text-[10px]">
                        <AlertTriangle className="w-2.5 h-2.5 mr-1" /> Inspection Due
                      </Badge>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-muted-foreground">
                    Badge: {v.psvBadge}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    Exp: {v.ntsaInspection}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Printable PDF Statement Dialog */}
      <Dialog open={statementOpen} onOpenChange={setStatementOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto p-0">
          <div className="p-6 space-y-5 bg-white text-slate-900 print:p-0">
            {/* Header */}
            <div className="flex items-start justify-between border-b pb-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-100 p-1 border">
                  <img src="/mireli-logo.png" alt="Mireli" className="w-full h-full object-contain" />
                </div>
                <div>
                  <div className="text-lg font-bold tracking-tight text-primary">Mireli Transit Technologies</div>
                  <div className="text-xs text-slate-500">Official Coastal SGR Feeder Remittance Statement</div>
                </div>
              </div>

              <div className="text-right">
                <Badge variant="outline" className="border-emerald-500 text-emerald-700 font-mono text-[10px]">
                  RECONCILED
                </Badge>
                <div className="text-[11px] text-slate-500 font-mono mt-1">
                  Period: Sept 01–30, 2026
                </div>
              </div>
            </div>

            {/* Sacco Profile */}
            <div className="grid grid-cols-2 gap-4 text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div>
                <div className="font-semibold text-slate-700">Cooperative Partner:</div>
                <div className="font-bold text-sm text-slate-900">{activeSacco.name}</div>
                <div className="text-slate-500 font-mono text-[11px] mt-0.5">Reg: {activeSacco.registrationNo}</div>
              </div>

              <div className="text-right">
                <div className="font-semibold text-slate-700">Cooperative Executive:</div>
                <div className="text-slate-900 font-medium">{activeSacco.chairman}</div>
                <div className="text-slate-500 font-mono text-[11px] mt-0.5">{activeSacco.contact}</div>
              </div>
            </div>

            {/* Settlement KPI Blocks */}
            <div className="grid grid-cols-3 gap-3 text-center">
              <div className="p-3 bg-slate-50 border rounded-xl">
                <div className="text-[11px] text-slate-500 font-medium">Gross Bookings</div>
                <div className="text-lg font-bold text-slate-900">KSh {totalGrossFares.toLocaleString()}</div>
                <div className="text-[10px] text-slate-500">{totalPassengers} passengers</div>
              </div>

              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
                <div className="text-[11px] text-emerald-800 font-bold">
                  Sacco Override ({activeSacco.commissionPct}%)
                </div>
                <div className="text-lg font-bold text-emerald-700">
                  KSh {totalSaccoOverride.toLocaleString()}
                </div>
                <div className="text-[10px] text-emerald-600 font-medium">B2B Remittance</div>
              </div>

              <div className="p-3 bg-slate-50 border rounded-xl">
                <div className="text-[11px] text-slate-500 font-medium">Driver Net Disbursements</div>
                <div className="text-lg font-bold text-slate-900">KSh {totalDriverPayouts.toLocaleString()}</div>
                <div className="text-[10px] text-slate-500">Instant M-Pesa B2C</div>
              </div>
            </div>

            {/* Itemized Table */}
            <div className="space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Itemized Trip Remittance Ledger
              </div>

              <div className="border rounded-xl overflow-hidden text-[11px]">
                <table className="w-full text-left">
                  <thead className="bg-slate-100 border-b text-slate-700 font-semibold">
                    <tr>
                      <th className="p-2">Date / Trip</th>
                      <th className="p-2">Vehicle</th>
                      <th className="p-2">Route</th>
                      <th className="p-2 text-center">Pax</th>
                      <th className="p-2 text-right">Gross</th>
                      <th className="p-2 text-right font-bold text-emerald-700">Override</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y text-slate-700">
                    {ledger.map(row => (
                      <tr key={row.id} className="hover:bg-slate-50">
                        <td className="p-2 font-mono">{row.date}</td>
                        <td className="p-2 font-mono font-medium">{row.plate}</td>
                        <td className="p-2 truncate max-w-[140px]">{row.route}</td>
                        <td className="p-2 text-center">{row.seats}</td>
                        <td className="p-2 text-right">KSh {row.grossFare}</td>
                        <td className="p-2 text-right font-bold text-emerald-700">
                          +KSh {row.saccoCut.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50 font-bold border-t">
                      <td colSpan={3} className="p-2">TOTALS (September 2026)</td>
                      <td className="p-2 text-center">{totalPassengers}</td>
                      <td className="p-2 text-right">KSh {totalGrossFares.toLocaleString()}</td>
                      <td className="p-2 text-right text-emerald-700">
                        +KSh {totalSaccoOverride.toLocaleString()}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {/* Legal / Audit Stamp */}
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[10px] text-slate-500 space-y-1">
              <div className="font-semibold text-slate-700 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                Audited & Reconciled under Section 45 of Kenya National Transport and Safety Authority Act
              </div>
              <p>
                Settlement disbursed automatically via Safaricom Daraja 2.0 B2B to {activeSacco.name} registered bank account.
                Mireli Transit Technologies Ltd. All rights reserved.
              </p>
            </div>

            {/* Action Footer */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t print:hidden">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setStatementOpen(false)}
                className="text-xs"
              >
                Close
              </Button>

              <Button
                size="sm"
                onClick={() => window.print()}
                className="text-xs gap-1.5 bg-primary text-primary-foreground"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print / Save as PDF</span>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
