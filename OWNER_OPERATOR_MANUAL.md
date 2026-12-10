# MIRELI OWNER & OPERATOR COMMAND MANUAL
## Complete Operational Guide for Managing the SGR Feeder Transit Platform

Welcome, Owner. This document is your complete executive runbook for running, administering, and scaling **Mireli** across Kenya's coastal SGR corridor (Mombasa Terminus – Likoni, Diani, Nyali, Bamburi, Mtwapa, and Malindi).

---

## 1. Quick Navigation: The 3 Core App Portals

The platform is built as a unified, high-performance monolith with clean route isolation:

| Portal | Direct URL | Who Uses It |
| :--- | :--- | :--- |
| **Passenger Booking App** | `https://mireli.co.ke/passenger` (or `/`) | Commuters, tourists, hotel guests booking SGR feeder seats |
| **Driver Cockpit** | `https://mireli.co.ke/driver` | Matatu, shuttle, and taxi drivers (also wraps into the Android APK) |
| **Owner / Admin Console** | `https://mireli.co.ke/admin` | Platform Owner, Dispatchers, Fleet Managers, Support |

---

## 2. How to Access the Admin / Owner Console

1. Navigate to:
   ```text
   http://localhost:3000/admin (Local)
   https://mireli.co.ke/admin (Production)
   ```
2. **Owner Credentials**:
   - **Admin Identifier (Email)**:
     - `admin@mireli.co.ke`
     - `owner@mireli.co.ke`
     - `demitri@mireli.co.ke` (or `admin@msafiri.co.ke`)
   - **Verification OTP**: Enter any 4–6 digit code (or the SMS/email OTP in live mode).
   - **Admin 2FA Security Passkey**:
     ```text
     msafiri2026
     ```
3. Once entered, the system establishes an authenticated, audit-logged session and opens the full **Owner Command Center**.

---

## 3. The 9 Core Operations in the Admin Command Center

### 1. SGR Arrivals Monitoring (Outbound Trains)
- **What it does**: Tracks trains arriving from Nairobi into Mombasa Terminus (03:55 Night Train, 14:00 Inter-County, 20:30 Express).
- **Owner Action**:
  - Open **Admin → Arrivals**.
  - Select the arriving train.
  - See how many passengers deboarding need rides to South Coast (Likoni, Diani) vs North Coast (Nyali, Bamburi, Mtwapa).
  - Inspect assigned cabs waiting in the terminal parking bay.

### 2. SGR Departures Monitoring (Inbound Feeder Runs)
- **What it does**: Tracks coastal passengers traveling to Mombasa Terminus before the 08:00, 15:00, and 22:00 train cutoffs.
- **Owner Action**:
  - Open **Admin → Departures**.
  - Monitor cab fill percentages (`filling` vs `locked` vs `departed`).
  - Ensure vehicles hit the 70% passenger threshold or depart on their guaranteed reverse-engineered departure schedule.

### 3. Stage Coverage & Live Map Gaps
- **What it does**: Visualizes the coastal corridor from Diani in the south to Malindi in the north.
- **The Red Alert System**:
  - If passengers book seats at a stage (e.g., *Fayaz Kona Mpya* or *Bamburi Total*) but **no driver is assigned or online**, a prominent **Red Coverage Gap Alert** fires on your dashboard.
  - **Your Action**: Contact an idle driver or trigger the auto-assign engine to reposition supply.

### 4. Algorithmic Auto-Assign Engine
- **What it does**: Batch-matches unassigned passenger bookings with optimal capacity vehicles (4-seater sedans, 7-seater Noah/Voxy, 14-seater HiAce vans).
- **Owner Action**:
  - Open **Admin → Auto**.
  - Select the train departure.
  - Click **"Run Auto-Assignment Engine"**.
  - The greedy matching algorithm maximizes fill rate, balances vehicle capacity, and generates verified passenger manifests.

### 5. Managing Private Charters
- **What it does**: Handles passengers or families booking an entire vehicle exclusively.
- **Pricing formula**:
  $$\text{Charter Fare} = \text{Base Fare} \times \text{Vehicle Capacity} \times 1.30$$
- **Owner Action**:
  - Open **Admin → Charters**.
  - When a driver accepts a charter, their vehicle is **locked**: no pooled bookings can enter that cab.
  - You can track active charters and cancel or reassign in case of vehicle breakdown.

### 6. Managing Drivers & Vehicles (Vetting & Compliance)
- **Required Documents for Verified Drivers**:
  1. National ID card
  2. Valid Kenyan Driving License (DL) with PSV endorsement
  3. NTSA PSV Badge
  4. Certificate of Good Conduct
  5. Vehicle Commercial PSV Insurance
  6. NTSA Inspection Certificate
- **Owner Action**:
  - Review submitted documents via the database or API (`/api/drivers/documents`).
  - Switch driver status from `pending_verification` to `verified` or `rejected`.
  - Drivers cannot go online or receive SGR booking alerts until approved by you.

### 7. SACCO Partner Management
- **What it does**: Allows registered Matatu Saccos (e.g. Likoni Matatu Sacco, Coast Travelers Sacco, Diani Express) to partner with Mireli without conflict.
- **Owner Action**:
  - Open **Admin → Sacco**.
  - View fleet compliance, active vehicles per Sacco, and the **1.5% - 2.0% Sacco management override** automatically calculated per trip.

### 8. Hotel & Resort Concierge Portal
- **What it does**: Gives Diani Beach and North Coast resorts a dedicated front-desk booking tool for tourists heading to the SGR.
- **Owner Action**:
  - Open **Admin → Concierge**.
  - Provide front-desk staff with partner access to book guest transfers in 30 seconds.
  - Review concierge commissions and pickup manifests.

### 9. Financial Management & M-Pesa Revenue Splits
- **The Revenue Split**:
  - **Platform Commission**: **11%** (retained in your Mireli Paybill/Till).
  - **Driver Payout**: **89%** (disbursed automatically via Safaricom Daraja B2C to the driver's phone upon trip completion).
  - **SACCO Cut**: Optional 1.5% management fee if the vehicle is affiliated with an active Sacco.
- **Owner Action**:
  - Open **Admin → Revenue**.
  - Review gross bookings, platform profit, payouts pending, and MRG (Minimum Revenue Guarantee) subsidies.

---

## 4. How the Security & Boarding Verification Works

### The 4-Digit Boarding PIN (Anti-Touting / Zero-Dispute)
1. When a passenger pays via M-Pesa, their screen immediately displays a dynamic **4-digit Boarding PIN** (e.g., `7294`), also delivered via SMS.
2. At the pickup stage (or SGR bay), the passenger boards the designated car (`KDA 412M`).
3. The driver **must enter this 4-digit PIN** into their Driver Cockpit to verify the passenger.
4. The driver cannot swipe "Start Trip" until all passengers have been PIN-verified. This prevents passengers from entering the wrong vehicle or touts stealing passengers.

---

## 5. Production Deployment Guide

### A. Environment Variables Setup
Copy `.env.example` to `.env.production` and populate your live credentials:
- **`DATABASE_URL`**: Supabase or Neon PostgreSQL connection string.
- **`DARAJA_*`**: Your live Safaricom Daraja B2B/B2C credentials from [developer.safaricom.co.ke](https://developer.safaricom.co.ke).
- **`AFRICASTALKING_*`**: Your Africa's Talking SMS API key and sender ID `MIRELI`.

### B. Database Migration to Production
```bash
# Push schema to live PostgreSQL database
npx prisma db push

# Generate Prisma Client
npx prisma generate

# Seed initial stages, SGR schedules, and admin
npx tsx scripts/seed-db.ts
```

### C. Deploying to Vercel or Custom VPS
```bash
# Test production build
npm run build

# Start production server
npm run start
```

### D. Packaging the Driver Android App (Capacitor)
```bash
# 1. Initialize Capacitor
npx cap init "Mireli Driver" "ke.co.mireli.driver" --web-dir "out"

# 2. Add Android Platform
npx cap add android

# 3. Open in Android Studio and build APK
npx cap open android
```
The resulting `.apk` can be installed directly on drivers' phones or published to the Google Play Store under **"Mireli Driver"**.
