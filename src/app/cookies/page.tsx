import { LegalPage } from "@/components/legal/legal-page";

export const metadata = {
  title: "Cookie Policy — Mi-Reli",
  description: "Which cookies and local storage Mi-Reli uses, why, and how to control them.",
};

export default function CookiePolicyPage() {
  return (
    <LegalPage
      title="Cookie Policy"
      subtitle="Mi-Reli uses a small number of cookies and similar browser storage to keep you signed in and your booking working. We do not use advertising or cross-site tracking cookies."
    >
      <section>
        <h2>1. Essentials (always on)</h2>
        <ul className="list-disc space-y-0.5 pl-4">
          <li><strong className="text-foreground">Session cookie</strong> — keeps you signed in and your booking intact. Without it the app cannot work.</li>
          <li><strong className="text-foreground">Local storage</strong> — remembers saved places (Home, Work), your cookie choice, and in-progress trip details on your device.</li>
          <li><strong className="text-foreground">Staff session cookie</strong> — used only by Mi-Reli administrators and finance reviewers after verified sign-in.</li>
        </ul>
      </section>

      <section>
        <h2>2. Service worker cache</h2>
        <p>
          If you install Mi-Reli to your home screen, a service worker stores the app shell and recent
          pages on your device so the app opens quickly and works briefly offline. You can clear it by
          removing the app or clearing site data in your browser.
        </p>
      </section>

      <section>
        <h2>3. What we do not use</h2>
        <p>
          We do not run advertising cookies, social-media pixels, cross-site trackers, or third-party
          analytics products that profile you. Map tiles are loaded from our own origin.
        </p>
      </section>

      <section>
        <h2>4. Payment and map services</h2>
        <p>
          When you pay with M-Pesa, the payment prompt is handled by Safaricom and no Mi-Reli cookie is
          set by that flow. Map data is served through Mi-Reli rather than a third-party script.
        </p>
      </section>

      <section>
        <h2>5. Your choice</h2>
        <p>
          Essential storage cannot be switched off without breaking sign-in and checkout. You can clear
          all cookies and site storage at any time in your browser settings; you will simply be signed
          out and asked to sign in again.
        </p>
      </section>
    </LegalPage>
  );
}
