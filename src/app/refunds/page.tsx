import { LegalPage } from "@/components/legal/legal-page";

export const metadata = {
  title: "Refund Policy — Mi-Reli",
  description: "When Mi-Reli refunds a fare, how refunds are paid, and how long they take.",
};

export default function RefundPolicyPage() {
  return (
    <LegalPage
      title="Refund Policy"
      subtitle="This policy explains when a fare is refunded, how late cancellations are handled, and how refunds are paid back to you."
    >
      <section>
        <h2>1. Cancelling before pickup</h2>
        <ul className="list-disc space-y-0.5 pl-4">
          <li>
            <strong className="text-foreground">More than 24 hours before pickup</strong> — full refund
            of the fare you paid.
          </li>
          <li>
            <strong className="text-foreground">Within 24 hours of pickup</strong> — 75% of the fare is
            returned to you as Mi-Reli credit, valid for 30 days. The remainder covers the seat or cab
            we held for you.
          </li>
        </ul>
        <p>
          The exact tier and amount are shown before you confirm a cancellation in the app.
        </p>
      </section>

      <section>
        <h2>2. City rides</h2>
        <p>
          If you cancel a paid City Ride before the trip starts, the fare is refunded in full. Once the
          ride is in progress, the fare is no longer refundable.
        </p>
      </section>

      <section>
        <h2>3. Driver cancellations and unavailability</h2>
        <p>
          If no approved cab can serve your booking, or the assigned driver cancels before pickup, you
          receive a full refund or, where you prefer, Mi-Reli credit.
        </p>
      </section>

      <section>
        <h2>4. No-shows</h2>
        <p>
          If you miss your train or are not at the stage at the agreed pickup time, the ride may be
          treated as a no-show. The terms shown at checkout apply, and a no-show is not refundable.
        </p>
      </section>

      <section>
        <h2>5. How refunds are paid</h2>
        <ul className="list-disc space-y-0.5 pl-4">
          <li>Refunds go back to the M-Pesa number used to pay.</li>
          <li>Mi-Reli credit is applied to your next booking and cannot be paid out as cash.</li>
          <li>
            Refunds are processed as soon as the payment provider confirms the reversal; the time it
            reaches your phone depends on Safaricom, typically within a few business days.
          </li>
        </ul>
      </section>

      <section>
        <h2>6. Disputes</h2>
        <p>
          If a refund has not arrived, or you disagree with a charge, email Mi-Reli Support from the
          account or phone number you booked with and quote your booking code. We aim to respond within
          three working days.
        </p>
      </section>

      <section>
        <h2>7. Your statutory rights</h2>
        <p>
          Nothing in this policy removes rights you have under Kenyan consumer protection law. If you
          were charged for a ride that was not provided, you are entitled to a refund regardless of the
          windows above.
        </p>
      </section>
    </LegalPage>
  );
}
