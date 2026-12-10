'use client';

import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { useFeederStore } from '@/store/feeder-store';
import { PassengerView } from './PassengerView';
import { DriverView } from './DriverView';
import { AdminView } from './AdminView';
import { SplashScreen } from './SplashScreen';
import { LoginScreen } from './LoginScreen';
import {
  Train as TrainIcon,
  User,
  Car,
  Info,
  X,
  Shield,
  Crown,
  Anchor,
  MapPin,
  Lock,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { t } from '@/lib/feeder/translations';

interface FeederAppProps {
  initialRole?: 'passenger' | 'driver' | 'admin';
  skipSplash?: boolean;
}

export function FeederApp({ initialRole, skipSplash = false }: FeederAppProps = {}) {
  const role = useFeederStore(s => s.role);
  const setRole = useFeederStore(s => s.setRole);
  const logout = useFeederStore(s => s.logout);
  const locale = useFeederStore(s => s.locale);
  const setLocale = useFeederStore(s => s.setLocale);
  const checkSessionExpiry = useFeederStore(s => s.checkSessionExpiry);
  const [showSplash, setShowSplash] = useState(!skipSplash);
  const [aboutOpen, setAboutOpen] = useState(false);
  const hydrateFromServer = useFeederStore(s => s.hydrateFromServer);
  const hydrated = useFeederStore(s => s.hydrated);
  const session = useFeederStore(s => s.session);

  // Load the canonical catalogs (stages/trains/cabs/settings) from the DB —
  // the client store boots empty. Re-run when a session appears so the
  // driver view can resolve activeDriverCabId from the fresh session.
  useEffect(() => {
    void hydrateFromServer().catch(() => undefined);
  }, [hydrateFromServer, session?.userId]);

  // While the catalogs load, paint the shell instead of role screens with
  // empty data.
  const catalogsLoading = !hydrated;

  useEffect(() => {
    if (initialRole) {
      setRole(initialRole);
    }
  }, [initialRole, setRole]);

  // Check session expiry every 30 seconds
  useEffect(() => {
    if (!session) return;
    const interval = setInterval(() => {
      checkSessionExpiry();
    }, 30000);
    return () => clearInterval(interval);
  }, [session, checkSessionExpiry]);

  // If splash is done and no session, show login screen
  if (!showSplash && !session) {
    return <LoginScreen />;
  }

  // Catalogs still loading — show a light shell instead of empty role screens.
  if (catalogsLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <img src="/mireli-logo.png" alt="Mireli" className="w-14 h-14 rounded-2xl bg-white p-1 shadow animate-pulse" />
          <div className="text-xs text-muted-foreground">Loading live fleet data…</div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-background">
      {/* Splash screen — shows on launch */}
      {showSplash && <SplashScreen onDone={() => setShowSplash(false)} />}

      {/* Top bar — iOS Frosted Translucent Header */}
      <header className="sticky top-0 z-30 bg-[#F2F2F7]/85 dark:bg-[#000000]/85 backdrop-blur-xl supports-[backdrop-filter]:bg-[#F2F2F7]/80 dark:supports-[backdrop-filter]:bg-[#000000]/80 border-b border-black/[0.08] dark:border-white/[0.12] transition-colors">
        <div className="mx-auto max-w-md px-4 py-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div
              className="w-10 h-10 rounded-[12px] overflow-hidden select-none shadow-[0_2px_8px_rgba(0,0,0,0.08)] border border-black/[0.06] dark:border-white/[0.1] active:scale-95 transition-transform"
              title="Mireli"
            >
              <img src="/mireli-logo.png" alt="Mireli" className="w-full h-full object-cover" />
            </div>
            <div className="leading-tight">
              <div className="font-bold text-base tracking-tight text-foreground font-display">Mireli</div>
              <div className="text-[11px] text-[#8E8E93] dark:text-[#98989D] -mt-0.5 font-medium tracking-wide">
                {role === 'admin' ? 'Admin Console' : role === 'driver' ? 'Driver Cockpit' : 'Mombasa Terminus'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {session && session.roles.length > 1 && (
              <button
                onClick={() => {
                  const otherRole = session.activeRole === 'driver' ? 'passenger' : 'driver';
                  setRole(otherRole);
                }}
                className="text-[11px] px-2.5 py-1 rounded-full bg-[#767680]/12 text-[#007AFF] font-medium hover:bg-[#767680]/20 active:scale-95 transition-all"
              >
                Switch to {session.activeRole === 'driver' ? 'Passenger' : 'Driver'}
              </button>
            )}
            {/* iOS Segmented Language Selector (EN | SW) */}
            <div className="flex items-center rounded-full bg-[#767680]/12 dark:bg-[#767680]/24 p-0.5 border border-black/[0.04] dark:border-white/[0.08] text-[11px] font-semibold">
              <button
                onClick={() => setLocale('en')}
                className={cn(
                  'px-2 py-0.5 rounded-full transition-all text-xs font-semibold ios-btn',
                  locale === 'en' ? 'bg-white dark:bg-[#2C2C2E] text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.12)]' : 'text-[#8E8E93] hover:text-foreground'
                )}
              >
                EN
              </button>
              <button
                onClick={() => setLocale('sw')}
                className={cn(
                  'px-2 py-0.5 rounded-full transition-all text-xs font-semibold ios-btn',
                  locale === 'sw' ? 'bg-white dark:bg-[#2C2C2E] text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.12)]' : 'text-[#8E8E93] hover:text-foreground'
                )}
              >
                SW
              </button>
            </div>

            {/* iOS Style Action Icons */}
            <button
              onClick={() => setAboutOpen(true)}
              className="p-2 rounded-full hover:bg-[#767680]/12 text-[#8E8E93] hover:text-foreground transition-colors ios-btn"
              aria-label="About"
            >
              <Info className="w-4 h-4" />
            </button>
            <button
              onClick={logout}
              className="text-[11px] font-medium text-[#FF3B30] hover:opacity-80 px-1.5 py-1 ios-btn"
            >
              {t('auth.logout', locale)}
            </button>
          </div>
        </div>

        {/* iOS Native Segmented Control — Passenger/Driver switcher */}
        {role !== 'admin' && session && (
          <div className="mx-auto max-w-md px-4 pb-2.5">
            <div className="grid grid-cols-2 p-0.5 rounded-[10px] bg-[#767680]/15 dark:bg-[#767680]/28 border border-black/[0.04] dark:border-white/[0.06]">
              <RoleButton active={role === 'passenger'} onClick={() => setRole('passenger')} icon={<User className="w-3.5 h-3.5" />} label={t('role.passenger', locale)} />
              <RoleButton active={role === 'driver'} onClick={() => setRole('driver')} icon={<Car className="w-3.5 h-3.5" />} label={t('role.driver', locale)} />
            </div>
          </div>
        )}
      </header>

      {/* Main content */}
      <main className="flex-1 mx-auto max-w-md w-full px-4 py-4">
        <AnimatePresence mode="wait">
          {role === 'passenger' && (
            <motion.div
              key="passenger"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 10 }}
              transition={{ duration: 0.18 }}
            >
              <PassengerView />
            </motion.div>
          )}
          {role === 'driver' && (
            <motion.div
              key="driver"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -10 }}
              transition={{ duration: 0.18 }}
            >
              <DriverView />
            </motion.div>
          )}
          {role === 'admin' && (
            <motion.div
              key="admin"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.18 }}
            >
              <AdminView />
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Footer */}
      <footer className="mt-auto border-t bg-background/95 backdrop-blur">
        <div className="mx-auto max-w-md px-4 py-2 text-center text-[10px] text-muted-foreground">
          msafiri · interactive prototype · data is simulated
        </div>
      </footer>

      <AboutSheet open={aboutOpen} onOpenChange={setAboutOpen} />
    </div>
  );
}

function RoleButton({ active, onClick, icon, label }: {
  active: boolean; onClick: () => void; icon: React.ReactNode; label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex items-center justify-center gap-1.5 py-1.5 rounded-[8px] text-[13px] font-semibold transition-all duration-200 ios-btn',
        active
          ? 'ios-segmented-item-active'
          : 'ios-segmented-item-inactive hover:text-foreground',
      )}
    >
      {icon} {label}
    </button>
  );
}

function AboutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const settings = useFeederStore(s => s.settings);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[90vh] overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="text-xl">msafiri — about</SheetTitle>
          <SheetDescription>
            An end-to-end prototype covering passenger booking, driver dispatch, and admin monitoring
            of cab–passenger connections at the Mombasa Terminus.
          </SheetDescription>
        </SheetHeader>

        <div className="px-4 pb-6 space-y-4 text-sm">
          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <TrainIcon className="w-4 h-4" /> Trains
            </h3>
            <p className="text-muted-foreground">
              <span className="font-medium text-foreground">Departures</span> (Mombasa → Nairobi): 08:00, 15:00, 22:00<br />
              <span className="font-medium text-foreground">Arrivals</span> (Nairobi → Mombasa): 04:00, 14:00, 20:30
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <MapPin className="w-4 h-4" /> Stages (agreed SGR collection points)
            </h3>
            <p className="text-muted-foreground text-xs">
              <span className="font-medium text-foreground">South Coast:</span> Likoni Ferry Container · Fayaz (Kona Mpya) · ShikaAdabu (Checkpoint) · Kombani · Naivas Diani<br />
              <span className="font-medium text-foreground">North Coast:</span> Kimbeni · Mtambo · Mtwapa · Malindi (location TBD)
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <Crown className="w-4 h-4 text-violet-600" /> Fare model
            </h3>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-xs">
              <li>Base fare <span className="font-medium text-foreground">KSh {settings.baseFareStage}</span> per seat for stage pickup (pooled)</li>
              <li>Off-stage: +<span className="font-medium text-foreground">KSh {settings.offStageSurchargePerKm}/km</span> beyond stage, capped at {settings.offStageMaxRadiusKm} km (beyond: "meet at nearest stage")</li>
              <li>Private charter: base × capacity × <span className="font-medium text-foreground">{settings.charterMultiplier}x</span> multiplier</li>
              <li>Nudge discount: {settings.nudgeDiscountPct}% off within {settings.nudgeWindowMin}m of cutoff</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <User className="w-4 h-4" /> Passenger side
            </h3>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-xs">
              <li>Pick a direction (to/from terminus), a train, and a stage</li>
              <li>Choose stage pickup or off-stage (with distance slider that affects fare live)</li>
              <li>Toggle "Book the whole vehicle" to switch to private charter</li>
              <li>Reserve a seat; see reverse-engineered leave time for departures</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <Car className="w-4 h-4" /> Driver side
            </h3>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-xs">
              <li>See manifest, fill threshold, accept/decline pooled requests</li>
              <li>Charter requests appear only if driver has no active pooled bookings</li>
              <li>Accepting a charter locks the cab — pooled requests hidden</li>
              <li>Start trip once threshold met (or charter accepted)</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <Shield className="w-4 h-4" /> Admin side (arrival monitoring)
            </h3>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-xs">
              <li><span className="font-medium">Arrivals tab</span>: per arriving train, see cabs positioned at each stage, waiting passengers, and coverage gaps</li>
              <li><span className="font-medium">Departures tab</span>: per departing train, cab fill status and threshold progress</li>
              <li><span className="font-medium">Stages tab</span>: full stage coverage map with inbound/outbound cab counts and gaps</li>
              <li><span className="font-medium">Charters tab</span>: all charter bookings and pending requests across the system</li>
              <li>Top alert surfaces coverage gaps (passengers waiting, no cab assigned)</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-base flex items-center gap-1.5">
              <Anchor className="w-4 h-4 text-violet-600" /> Try it
            </h3>
            <ul className="text-muted-foreground space-y-1 list-disc pl-4 text-xs">
              <li><b>Admin → Arrivals → 14:00 train</b>: see Likoni cluster gap (Fayaz & ShikaAdabu have passengers, no cab)</li>
              <li><b>Passenger → From Terminus → 14:00</b>: toggle off-stage, drag distance slider past 3km cap</li>
              <li><b>Passenger → book charter</b>: see fare = 450 × capacity × 1.3</li>
              <li><b>Driver → charter request</b>: see the lockout confirmation flow</li>
            </ul>
          </section>

          <Button className="w-full" onClick={() => onOpenChange(false)}>
            <X className="w-4 h-4 mr-1" /> Close
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
