'use client';

import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import {
  Hotel,
  Calendar,
  Clock,
  Car,
  User,
  Phone,
  CheckCircle2,
  Wallet,
  Sparkles,
  Luggage,
  Building,
  Send,
  Train as TrainIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useFeederStore } from '@/store/feeder-store';

export interface ConciergeBooking {
  id: string;
  hotelName: string;
  conciergeName: string;
  guestName: string;
  roomNumber: string;
  guestPhone: string;
  trainId: string;
  trainCode: string;
  trainTime: string;
  bookingType: 'vip_charter' | 'reserved_pooled';
  seats: number;
  luggagePieces: number;
  amountKSh: number;
  commissionKSh: number; // 5%
  status: 'confirmed' | 'dispatched' | 'completed';
  createdAt: string;
}

const PARTNER_HOTELS = [
  { id: 'h-diani-reef', name: 'Diani Reef Beach Resort & Spa', area: 'Diani South Coast', concierge: 'Hamisi M.' },
  { id: 'h-sarova', name: 'Sarova Whitesands Beach Resort', area: 'Bamburi North Coast', concierge: 'Fatuma Z.' },
  { id: 'h-baobab', name: 'Baobab Beach Resort & Spa', area: 'Diani South Coast', concierge: 'John O.' },
  { id: 'h-prideinn', name: 'PrideInn Flamingo Beach Resort', area: 'Shanzu North Coast', concierge: 'Amina K.' },
  { id: 'h-airbnb-diani', name: 'Diani Pearl Luxury Villas (Airbnb)', area: 'Ukunda Diani', concierge: 'Superhost Kevin' },
];

const INITIAL_CONCIERGE_BOOKINGS: ConciergeBooking[] = [
  {
    id: 'cb-101',
    hotelName: 'Diani Reef Beach Resort & Spa',
    conciergeName: 'Hamisi M.',
    guestName: 'Dr. Robert Van Der Merwe',
    roomNumber: 'Villa 14',
    guestPhone: '+254 712 345 678',
    trainId: 't-dep-2',
    trainCode: 'Madaraka Express',
    trainTime: '15:00',
    bookingType: 'vip_charter',
    seats: 4,
    luggagePieces: 4,
    amountKSh: 3500,
    commissionKSh: 175,
    status: 'confirmed',
    createdAt: '10:15 AM',
  },
  {
    id: 'cb-102',
    hotelName: 'Sarova Whitesands Beach Resort',
    conciergeName: 'Fatuma Z.',
    guestName: 'Sarah Jenkins & Family',
    roomNumber: 'Suite 402',
    guestPhone: '+254 722 987 654',
    trainId: 't-dep-2',
    trainCode: 'Madaraka Express',
    trainTime: '15:00',
    bookingType: 'reserved_pooled',
    seats: 3,
    luggagePieces: 3,
    amountKSh: 1350,
    commissionKSh: 68,
    status: 'dispatched',
    createdAt: '11:30 AM',
  },
];

export function ConciergePortal() {
  const trains = useFeederStore(s => s.trains);
  const [bookings, setBookings] = useState<ConciergeBooking[]>(INITIAL_CONCIERGE_BOOKINGS);
  const [selectedHotelId, setSelectedHotelId] = useState(PARTNER_HOTELS[0].id);
  const [guestName, setGuestName] = useState('');
  const [roomNumber, setRoomNumber] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [selectedTrainId, setSelectedTrainId] = useState('t-dep-2');
  const [bookingType, setBookingType] = useState<'vip_charter' | 'reserved_pooled'>('vip_charter');
  const [seats, setSeats] = useState(2);
  const [luggagePieces, setLuggagePieces] = useState(2);
  const { toast } = useToast();

  const hotel = PARTNER_HOTELS.find(h => h.id === selectedHotelId) || PARTNER_HOTELS[0];
  const inboundTrains = trains.filter(t => t.direction === 'inbound');
  const train = trains.find(t => t.id === selectedTrainId) ?? inboundTrains[0];

  const totalCommissionKSh = bookings.reduce((sum, b) => sum + b.commissionKSh, 0);
  const totalBookingsCount = bookings.length;

  function handleCreateBooking() {
    if (!guestName || !roomNumber) {
      toast({
        title: 'Missing Guest Details',
        description: 'Please enter guest name and room/villa number.',
        variant: 'destructive',
      });
      return;
    }

    const amountKSh = bookingType === 'vip_charter' ? 3500 : seats * 450;
    const commissionKSh = Math.round(amountKSh * 0.05); // 5% concierge reward

    const newBooking: ConciergeBooking = {
      id: `cb-${Date.now().toString().slice(-4)}`,
      hotelName: hotel.name,
      conciergeName: hotel.concierge,
      guestName,
      roomNumber,
      guestPhone: guestPhone || '+254 700 000 000',
      trainId: train.id,
      trainCode: train.code,
      trainTime: train.time,
      bookingType,
      seats: bookingType === 'vip_charter' ? 4 : seats,
      luggagePieces,
      amountKSh,
      commissionKSh,
      status: 'confirmed',
      createdAt: 'Just now',
    };

    setBookings([newBooking, ...bookings]);

    toast({
      title: 'VIP Guest Transfer Reserved',
      description: `${guestName} (${roomNumber}) booked for ${train.code} (${train.time}). +KSh ${commissionKSh} commission credited.`,
    });

    setGuestName('');
    setRoomNumber('');
    setGuestPhone('');
  }

  return (
    <div className="space-y-4">
      {/* Hospitality Header & Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-amber-500/20 flex items-center justify-center shrink-0">
                <Hotel className="w-4 h-4 text-amber-600" />
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Partner Resorts</div>
                <div className="text-lg font-bold text-foreground">{PARTNER_HOTELS.length} Coastal Hotels</div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-emerald-500/30 bg-emerald-500/5">
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/20 flex items-center justify-center shrink-0">
                <Wallet className="w-4 h-4 text-emerald-600" />
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Concierge Payout Pool (5%)</div>
                <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
                  KSh {totalCommissionKSh.toLocaleString()}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="p-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-primary/20 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-4 h-4 text-primary" />
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Hotel Transfers</div>
                <div className="text-lg font-bold text-foreground">{totalBookingsCount} Guests Handled</div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Hotel Selection & Booking Form */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-sm font-bold flex items-center gap-2">
                <Building className="w-4 h-4 text-primary" />
                Hospitality Concierge Dispatch Desk
              </CardTitle>
              <CardDescription className="text-xs">
                Direct booking portal for resort front desks, tour operators, and luxury Airbnb villas
              </CardDescription>
            </div>
            <Badge variant="outline" className="text-[10px] bg-primary/10 text-primary border-primary/30">
              5% Instant Commission
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 pt-0">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Hotel Selector */}
            <div>
              <Label className="text-xs">Partner Resort / Villa</Label>
              <select
                value={selectedHotelId}
                onChange={e => setSelectedHotelId(e.target.value)}
                className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-xs mt-1"
              >
                {PARTNER_HOTELS.map(h => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.area})
                  </option>
                ))}
              </select>
            </div>

            {/* Train Selector */}
            <div>
              <Label className="text-xs">Catching Which SGR Train?</Label>
              <select
                value={selectedTrainId}
                onChange={e => setSelectedTrainId(e.target.value)}
                className="w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-xs mt-1"
              >
                {inboundTrains.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.code} — Departs {t.time}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Guest Full Name</Label>
              <Input
                placeholder="e.g. Mr. Johnathan Davis"
                value={guestName}
                onChange={e => setGuestName(e.target.value)}
                className="h-9 text-xs mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">Room / Villa Number</Label>
              <Input
                placeholder="e.g. Ocean Suite 204"
                value={roomNumber}
                onChange={e => setRoomNumber(e.target.value)}
                className="h-9 text-xs mt-1"
              />
            </div>
            <div>
              <Label className="text-xs">Guest Mobile Number (Optional)</Label>
              <Input
                placeholder="e.g. +254 7XX XXX XXX"
                value={guestPhone}
                onChange={e => setGuestPhone(e.target.value)}
                className="h-9 text-xs mt-1"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Booking Type */}
            <div>
              <Label className="text-xs">Transfer Service Class</Label>
              <div className="grid grid-cols-2 gap-1.5 mt-1">
                <button
                  type="button"
                  onClick={() => setBookingType('vip_charter')}
                  className={cn(
                    'p-2 rounded-lg border text-xs font-semibold text-center transition-all',
                    bookingType === 'vip_charter'
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary/40 text-muted-foreground'
                  )}
                >
                  VIP Private (KSh 3,500)
                </button>
                <button
                  type="button"
                  onClick={() => setBookingType('reserved_pooled')}
                  className={cn(
                    'p-2 rounded-lg border text-xs font-semibold text-center transition-all',
                    bookingType === 'reserved_pooled'
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-secondary/40 text-muted-foreground'
                  )}
                >
                  Pooled Seats (KSh 450)
                </button>
              </div>
            </div>

            {/* Seats */}
            {bookingType === 'reserved_pooled' && (
              <div>
                <Label className="text-xs">Seats Required</Label>
                <Input
                  type="number"
                  min={1}
                  max={6}
                  value={seats}
                  onChange={e => setSeats(Number(e.target.value))}
                  className="h-9 text-xs mt-1"
                />
              </div>
            )}

            {/* Luggage Pieces */}
            <div>
              <Label className="text-xs">Luggage Pieces (Suitcases)</Label>
              <Input
                type="number"
                min={0}
                max={10}
                value={luggagePieces}
                onChange={e => setLuggagePieces(Number(e.target.value))}
                className="h-9 text-xs mt-1"
              />
            </div>
          </div>

          <Button
            size="sm"
            onClick={handleCreateBooking}
            className="w-full h-10 text-xs font-bold gap-1.5 mt-1"
          >
            <Sparkles className="w-4 h-4 text-amber-300" />
            Confirm Resort Transfer & Earn +KSh {Math.round((bookingType === 'vip_charter' ? 3500 : seats * 450) * 0.05)} Commission
          </Button>
        </CardContent>
      </Card>

      {/* Active Concierge Bookings Table */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold">Recent Resort Guest Dispatches</CardTitle>
        </CardHeader>
        <CardContent className="pt-0 space-y-2">
          {bookings.map(b => (
            <div
              key={b.id}
              className="p-3 rounded-xl border bg-card flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-foreground">{b.guestName}</span>
                  <Badge variant="outline" className="text-[9px] bg-secondary">
                    {b.roomNumber}
                  </Badge>
                  <Badge
                    variant="secondary"
                    className={cn(
                      'text-[9px]',
                      b.bookingType === 'vip_charter' ? 'bg-amber-100 text-amber-800' : 'bg-primary/10 text-primary'
                    )}
                  >
                    {b.bookingType === 'vip_charter' ? 'VIP Private Charter' : `${b.seats} Pooled Seats`}
                  </Badge>
                </div>
                <div className="text-[11px] text-muted-foreground flex items-center gap-2">
                  <span>{b.hotelName}</span>
                  <span>·</span>
                  <span>{b.trainCode} ({b.trainTime})</span>
                  <span>·</span>
                  <span className="flex items-center gap-0.5">
                    <Luggage className="w-3 h-3" /> {b.luggagePieces} bags
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 self-end md:self-auto">
                <div className="text-right">
                  <div className="font-bold text-foreground">KSh {b.amountKSh.toLocaleString()}</div>
                  <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                    +KSh {b.commissionKSh} concierge cut (5%)
                  </div>
                </div>
                <Badge
                  variant="outline"
                  className={cn(
                    'text-[10px] font-semibold capitalize',
                    b.status === 'confirmed' && 'border-primary/40 text-primary bg-primary/5',
                    b.status === 'dispatched' && 'border-emerald-500/40 text-emerald-700 bg-emerald-50'
                  )}
                >
                  {b.status}
                </Badge>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
