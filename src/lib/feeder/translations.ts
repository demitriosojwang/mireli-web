// Coastal Kiswahili & English Translation Engine for msafiri
// Authored for authentic coastal Kenyan public transport dialect (Mombasa / Diani / Malindi)

export type Locale = 'en' | 'sw';

export const TRANSLATIONS: Record<Locale, Record<string, string>> = {
  en: {
    // Header & Brand
    'app.name': 'msafiri',
    'app.subtitle': 'Mombasa Terminus · Kenya Coast',
    'app.tagline': 'Ride · Connect · Journey',
    'role.passenger': 'Passenger',
    'role.driver': 'Driver',
    'role.admin': 'Admin',
    'auth.logout': 'Logout',

    // Direction & Tabs
    'nav.toTerminus': 'To Terminus',
    'nav.fromTerminus': 'From Terminus',
    'nav.travelDate': 'TRAVELLING ON WHICH DATE?',
    'nav.today': 'Today',
    'nav.tomorrow': 'Tomorrow',
    'nav.pickDate': 'Pick date',
    'nav.catchingTrain': 'CATCHING WHICH TRAIN?',
    'nav.monitoringArrivals': 'MONITORING ARRIVALS AT',
    'nav.departs': 'DEPARTS',
    'nav.arrives': 'ARRIVES',

    // Map & Stages
    'map.title': 'INTERACTIVE CORRIDOR MAP',
    'map.tapPrompt': 'TAP ANY STAGE TO SELECT',
    'map.mombasaCorridor': 'MOMBASA SGR CORRIDOR',
    'map.ferryQueue': 'Ferry: ~18m queue',
    'map.stagePrompt': 'Tap stage to select',
    'stage.title': 'PICKUP STAGE',
    'stage.southCoast': 'SOUTH COAST',
    'stage.northCoast': 'NORTH COAST',
    'stage.waiting': 'waiting',
    'stage.travelMin': '~{m}m from terminus',

    // Booking & Passenger Actions
    'book.pooled': 'Pooled Seat (KSh 450)',
    'book.charter': 'Private Whole Cab',
    'book.bookNow': 'Confirm & Reserve Seat',
    'book.ticketHeld': 'SGR Ticket Held',
    'book.hasTicket': 'I have an SGR Madaraka Express ticket',
    'book.passengerName': 'Passenger Full Name',
    'book.phoneNumber': 'M-Pesa Mobile Number',
    'book.seatsLeft': 'seats left',
    'book.filling': 'Filling',
    'book.ready': 'Ready to Depart',
    'book.boardingPin': 'Uber 4-Digit Boarding PIN',
    'book.pinHelper': 'Give this PIN to your driver when boarding',

    // Driver Cockpit
    'driver.today': 'Today',
    'driver.trips': 'Trips',
    'driver.rating': 'Rating',
    'driver.streak': 'Streak Bonus',
    'driver.morningGuarantee': 'Morning Guarantee (MRG)',
    'driver.ntsaVetted': 'NTSA & Police Vetted',
    'driver.legalDocs': 'Legal Documents',
    'driver.nextTrip': 'Next SGR Feeder Trip',
    'driver.latestLeave': 'LATEST LEAVE',
    'driver.startTrip': 'Start Trip (Verify PIN)',
    'driver.completeTrip': 'Complete Trip & Cashout',
    'driver.turnaround': 'Return Round-Trip Pre-Matched',
    'driver.turnaroundSub': 'Deboarding passengers waiting at Terminus arrival bay',

    // Safety & SOS
    'safety.title': 'Passenger Safety Suite',
    'safety.shareWhatsApp': 'Shiriki Safari (Share via WhatsApp)',
    'safety.emergencySos': 'Emergency SOS (NTSA Reg 12)',
    'safety.sosTrigger': 'Trigger Police Escalation',
    'safety.sosActive': 'EMERGENCY DISPATCHED - POLICE NOTIFIED',
  },
  sw: {
    // Header & Brand
    'app.name': 'msafiri',
    'app.subtitle': 'Stesheni ya Mombasa · Pwani ya Kenya',
    'app.tagline': 'Safiri · Unganisha · Safari Yako',
    'role.passenger': 'Abiria',
    'role.driver': 'Dereva',
    'role.admin': 'Msimamizi',
    'auth.logout': 'Toka',

    // Direction & Tabs
    'nav.toTerminus': 'Kuelekea Stesheni',
    'nav.fromTerminus': 'Kutoka Stesheni',
    'nav.travelDate': 'UNASAFIRI TAREHE GANI?',
    'nav.today': 'Leo',
    'nav.tomorrow': 'Kesho',
    'nav.pickDate': 'Chagua tarehe',
    'nav.catchingTrain': 'UNAPANDA TRENI GANI?',
    'nav.monitoringArrivals': 'KUCHUNGUZA TRENI ZINAZOWASILI',
    'nav.departs': 'INAONDOKA',
    'nav.arrives': 'INAWASILI',

    // Map & Stages
    'map.title': 'RAMANI YA NJIA YA PWANI',
    'map.tapPrompt': 'BONYEZA KITUO CHOCHOTE KUCHAGUA',
    'map.mombasaCorridor': 'NJIA YA PWANI YA SGR',
    'map.ferryQueue': 'Kivuko: Foleni ya ~dakika 18',
    'map.stagePrompt': 'Chagua kituo',
    'stage.title': 'KITUO CHA KUPANDIA',
    'stage.southCoast': 'PWANI YA KUSINI (DIANI/LIKONI)',
    'stage.northCoast': 'PWANI YA KASKAZINI (NYALI/MALINDI)',
    'stage.waiting': 'wanangoja',
    'stage.travelMin': '~dakika {m} hadi stesheni',

    // Booking & Passenger Actions
    'book.pooled': 'Kiti cha Pamoja (KSh 450)',
    'book.charter': 'Kukodi Gari Zima',
    'book.bookNow': 'Thibitisha na Ulipe Kiti',
    'book.ticketHeld': 'Nina Tiketi ya SGR',
    'book.hasTicket': 'Tayari nina tiketi ya Madaraka Express',
    'book.passengerName': 'Jina Kamili la Abiria',
    'book.phoneNumber': 'Nambari ya Simu (M-Pesa)',
    'book.seatsLeft': 'viti vimesalia',
    'book.filling': 'Inajaa',
    'book.ready': 'Tayari Kuondoka',
    'book.boardingPin': 'Nambari ya Siri ya Kupandia (PIN)',
    'book.pinHelper': 'Mpe dereva wako nambari hii unapoingia garini',

    // Driver Cockpit
    'driver.today': 'Mapato ya Leo',
    'driver.trips': 'Safari',
    'driver.rating': 'Kiwango',
    'driver.streak': 'Bonasi ya Mfululizo',
    'driver.morningGuarantee': 'Uhakika wa Mapato ya Asubuhi (MRG)',
    'driver.ntsaVetted': 'Imeidhinishwa na NTSA na Polisi',
    'driver.legalDocs': 'Nyaraka za Kisheria',
    'driver.nextTrip': 'Safari Inayofuata ya SGR',
    'driver.latestLeave': 'MUDA WA MWISHO WA KUONDOKA',
    'driver.startTrip': 'Anzisha Safari (Hakiki PIN)',
    'driver.completeTrip': 'Kamilisha Safari na Upokee Malipo',
    'driver.turnaround': 'Safari ya Kurudi Imepatikana Tayari',
    'driver.turnaroundSub': 'Mabiria wanaoshuka wanangoja stesheni',

    // Safety & SOS
    'safety.title': 'Usalama wa Abiria',
    'safety.shareWhatsApp': 'Shiriki Safari (Kupitia WhatsApp)',
    'safety.emergencySos': 'Msaada wa Dharura (NTSA Reg 12)',
    'safety.sosTrigger': 'Piga Kengele ya Polisi wa Pwani',
    'safety.sosActive': 'MSAADA WA DHARURA UMEPELEKWA POLISI',
  },
};

export function t(key: string, locale: Locale = 'en', params?: Record<string, string | number>): string {
  const dict = TRANSLATIONS[locale] || TRANSLATIONS['en'];
  let str = dict[key] || TRANSLATIONS['en'][key] || key;
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    });
  }
  return str;
}
