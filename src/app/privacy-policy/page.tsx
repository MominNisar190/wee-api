import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Logo } from "@/components/ui/logo";

export const metadata: Metadata = {
  title: "Privacy Policy — WEE API",
  description:
    "Learn how WEE API collects, uses, and protects your personal data.",
};

const LAST_UPDATED = "July 11, 2026";

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-background text-white">
      {/* Header */}
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-4">
          <Link
            href="/"
            className="flex items-center gap-2 text-muted-foreground hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="text-sm">Back</span>
          </Link>

          <div className="flex items-center gap-2">
            <Logo size={32} iconOnly={false} uid="privacy" />
          </div>
        </div>
      </header>

      {/* Content */}
      <main className="mx-auto max-w-4xl px-6 py-12">
        <div className="mb-10">
          <h1 className="text-4xl font-bold text-white mb-3">Privacy Policy</h1>
          <p className="text-sm text-muted-foreground">
            Last updated: {LAST_UPDATED}
          </p>
        </div>

        <div className="prose prose-invert prose-slate max-w-none space-y-10 text-slate-300 leading-relaxed">
          {/* Introduction */}
          <section>
            <p>
              WEE API (&quot;we&quot;, &quot;our&quot;, or &quot;us&quot;) is
              committed to protecting your privacy. This Privacy Policy explains
              how we collect, use, disclose, and safeguard your information when
              you use our WhatsApp Business platform and related services
              (collectively, the &quot;Service&quot;).
            </p>
            <p className="mt-4">
              By accessing or using the Service, you agree to the terms of this
              Privacy Policy. If you do not agree, please discontinue use
              immediately.
            </p>
          </section>

          <Section title="1. Information We Collect">
            <Subsection title="1.1 Information You Provide">
              <ul className="list-disc pl-6 space-y-2">
                <li>
                  <strong className="text-white">Account data</strong> — name,
                  email address, and password when you register.
                </li>
                <li>
                  <strong className="text-white">
                    WhatsApp Business credentials
                  </strong>{" "}
                  — phone number ID, access tokens, and webhook configuration
                  you supply to connect your WhatsApp account.
                </li>
                <li>
                  <strong className="text-white">Contact data</strong> —
                  information about your WhatsApp contacts that you import or
                  that is created through messaging activity.
                </li>
                <li>
                  <strong className="text-white">Message content</strong> —
                  messages sent and received through the Service.
                </li>
                <li>
                  <strong className="text-white">Billing information</strong> —
                  payment details processed securely by our payment provider; we
                  do not store raw card numbers.
                </li>
              </ul>
            </Subsection>

            <Subsection title="1.2 Information Collected Automatically">
              <ul className="list-disc pl-6 space-y-2">
                <li>
                  <strong className="text-white">Usage data</strong> — pages
                  visited, features used, timestamps, and session duration.
                </li>
                <li>
                  <strong className="text-white">Device &amp; log data</strong>{" "}
                  — IP address, browser type, operating system, and error logs.
                </li>
                <li>
                  <strong className="text-white">Cookies</strong> — session and
                  preference cookies. See Section 6 for details.
                </li>
              </ul>
            </Subsection>
          </Section>

          <Section title="2. How We Use Your Information">
            <p>We use the information we collect to:</p>
            <ul className="list-disc pl-6 space-y-2 mt-3">
              <li>Provide, operate, and maintain the Service.</li>
              <li>
                Authenticate your identity and keep your account secure.
              </li>
              <li>
                Process and deliver WhatsApp messages, automations, and
                broadcast campaigns on your behalf.
              </li>
              <li>Respond to support requests and improve the Service.</li>
              <li>
                Send transactional emails (e.g., password reset, billing
                receipts).
              </li>
              <li>
                Comply with legal obligations and enforce our Terms of Service.
              </li>
              <li>
                Aggregate anonymised analytics to understand usage patterns.
              </li>
            </ul>
            <p className="mt-4">
              We do not sell your personal data to third parties.
            </p>
          </Section>

          <Section title="3. Sharing Your Information">
            <p>We may share your data with:</p>
            <ul className="list-disc pl-6 space-y-2 mt-3">
              <li>
                <strong className="text-white">Service providers</strong> —
                trusted vendors (hosting, payments, email delivery, analytics)
                who process data solely on our behalf under data-processing
                agreements.
              </li>
              <li>
                <strong className="text-white">Meta / WhatsApp</strong> — your
                messages pass through the WhatsApp Business API and are subject
                to{" "}
                <a
                  href="https://www.whatsapp.com/legal/privacy-policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:text-primary/80 transition-colors"
                >
                  Meta&apos;s Privacy Policy
                </a>
                .
              </li>
              <li>
                <strong className="text-white">Legal authorities</strong> — when
                required by law, court order, or to protect rights and safety.
              </li>
              <li>
                <strong className="text-white">Business transfers</strong> — in
                connection with a merger, acquisition, or sale of assets, your
                data may be transferred as part of that transaction.
              </li>
            </ul>
          </Section>

          <Section title="4. Data Retention">
            <p>
              We retain personal data for as long as your account is active or
              as needed to provide the Service. Message logs are retained for up
              to <strong className="text-white">90 days</strong> by default;
              you can delete them earlier from your account settings. You may
              request deletion of your account and associated data at any time
              (see Section 8).
            </p>
          </Section>

          <Section title="5. Security">
            <p>
              We implement industry-standard safeguards including TLS encryption
              in transit, AES-256 encryption at rest, access controls, and
              regular security reviews. No method of transmission over the
              internet is 100% secure; while we strive to protect your data, we
              cannot guarantee absolute security.
            </p>
          </Section>

          <Section title="6. Cookies">
            <p>We use the following types of cookies:</p>
            <ul className="list-disc pl-6 space-y-2 mt-3">
              <li>
                <strong className="text-white">Strictly necessary</strong> —
                session authentication and CSRF protection. These cannot be
                disabled.
              </li>
              <li>
                <strong className="text-white">Functional</strong> — remembering
                your preferences such as theme or language.
              </li>
              <li>
                <strong className="text-white">Analytics</strong> — anonymised
                usage statistics to improve the Service. You can opt out via
                your browser settings.
              </li>
            </ul>
          </Section>

          <Section title="7. Third-Party Links">
            <p>
              The Service may contain links to third-party websites. We have no
              control over and assume no responsibility for the content or
              privacy practices of any third-party site. We encourage you to
              review the privacy policy of every site you visit.
            </p>
          </Section>

          <Section title="8. Your Rights">
            <p>
              Depending on your jurisdiction, you may have the right to:
            </p>
            <ul className="list-disc pl-6 space-y-2 mt-3">
              <li>Access the personal data we hold about you.</li>
              <li>Request correction of inaccurate data.</li>
              <li>
                Request deletion of your data (&quot;right to be
                forgotten&quot;).
              </li>
              <li>
                Restrict or object to certain processing activities.
              </li>
              <li>
                Port your data to another service in a machine-readable format.
              </li>
              <li>Withdraw consent at any time where processing is consent-based.</li>
            </ul>
            <p className="mt-4">
              To exercise any of these rights, contact us at{" "}
              <a
                href="mailto:privacy@weeapi.com"
                className="text-primary hover:text-primary/80 transition-colors"
              >
                privacy@weeapi.com
              </a>
              . We will respond within 30 days.
            </p>
          </Section>

          <Section title="9. Children's Privacy">
            <p>
              The Service is not directed to individuals under the age of 16.
              We do not knowingly collect personal data from children. If you
              believe a child has provided us with personal data, please contact
              us and we will delete it promptly.
            </p>
          </Section>

          <Section title="10. International Data Transfers">
            <p>
              Your data may be stored and processed in countries outside your
              own. Where required, we rely on standard contractual clauses or
              other lawful transfer mechanisms to protect cross-border transfers
              in accordance with applicable law.
            </p>
          </Section>

          <Section title="11. Changes to This Policy">
            <p>
              We may update this Privacy Policy from time to time. When we do,
              we will revise the &quot;Last updated&quot; date at the top of
              this page. For material changes, we will notify you by email or
              via an in-app notice. Your continued use of the Service after
              changes take effect constitutes acceptance of the revised policy.
            </p>
          </Section>

          <Section title="12. Contact Us">
            <p>
              If you have questions or concerns about this Privacy Policy or our
              data practices, please reach out:
            </p>
            <address className="not-italic mt-3 space-y-1 text-slate-300">
              <p>
                <strong className="text-white">Email:</strong>{" "}
                <a
                  href="mailto:privacy@weeapi.com"
                  className="text-primary hover:text-primary/80 transition-colors"
                >
                  privacy@weeapi.com
                </a>
              </p>
              <p>
                <strong className="text-white">Website:</strong>{" "}
                <a
                  href="https://weeapi.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:text-primary/80 transition-colors"
                >
                  weeapi.com
                </a>
              </p>
            </address>
          </Section>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-border mt-16">
        <div className="mx-auto max-w-4xl px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-muted-foreground">
          <p>© {new Date().getFullYear()} WEE API. All rights reserved.</p>
          <div className="flex items-center gap-4">
            <Link
              href="/login"
              className="hover:text-white transition-colors"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="hover:text-white transition-colors"
            >
              Create account
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

/* ─────────────────────────────────────────────
   Small layout helpers to keep the JSX clean
───────────────────────────────────────────── */

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h2 className="text-xl font-semibold text-white mb-4">{title}</h2>
      {children}
    </section>
  );
}

function Subsection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-5">
      <h3 className="text-base font-medium text-white mb-3">{title}</h3>
      {children}
    </div>
  );
}
