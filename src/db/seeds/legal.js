/**
 * Starter legal pages. These are sensible templates, not legal advice:
 * the platform owner must review them with counsel (noted in the admin UI).
 */
import { GOOGLE_DATA_SECTION } from './legal-google.js';
import { aiTermsSection, aiUsePage } from './legal-ai.js';

export function legalPages({ brand, entity, email }) {
  const who = entity || brand;
  const contact = email ? `<a href="mailto:${email}">${email}</a>` : 'our support team';
  return [
    {
      slug: 'terms',
      title: 'Terms of Service',
      body: `<p>These Terms govern your use of ${brand}, provided by ${who}. By creating an account you agree to them.</p>
<h2>1. Your account</h2><p>You must give accurate information, keep your password and two-factor codes safe, and are responsible for activity in your workspace, including your team members.</p>
<h2>2. Using the service</h2><p>You may use ${brand} to communicate with your own customers about your business. You must follow our <a href="/legal/acceptable-use">Acceptable Use Policy</a> and the rules of every channel you connect (including WhatsApp Business, carrier SMS rules and telephone consumer-protection laws).</p>
<h2>3. Your content and your customers' data</h2><p>You own the content you upload and the data of your customers. You grant us a licence to host and process it only to provide the service. Our <a href="/legal/dpa">Data Processing Agreement</a> applies.</p>
<h2>4. AI output</h2><p>AI replies are generated automatically and can be wrong. You are responsible for the information you give your assistant and for reviewing important answers. You can hand any conversation to a human at any time.</p>
<h2>5. Third-party services</h2><p>Channels and payment providers (such as Meta, Twilio, Paystack, Flutterwave and Stripe) have their own terms and fees. Meta bills WhatsApp message fees to you directly.</p>
<h2>6. Plans, payment and cancellation</h2><p>Paid plans renew automatically until cancelled. You can cancel at any time from Billing; access continues to the end of the paid period.</p>
<h2>7. Availability</h2><p>We work hard to keep ${brand} available but do not guarantee uninterrupted service. Planned maintenance is announced in the app.</p>
<h2>8. Liability</h2><p>To the extent allowed by law, our total liability is limited to the fees you paid in the 12 months before the claim.</p>
<h2>9. Changes</h2><p>We will notify you of material changes at least 14 days before they take effect.</p>
<h2>10. Contact</h2><p>Questions? Contact ${contact}.</p>
${aiTermsSection({ brand, email })}`,
    },
    {
      slug: 'privacy',
      title: 'Privacy Policy',
      body: `<p>This policy explains how ${who} ("we") handles personal data when you use ${brand} and our website.</p>
<h2>Data we collect</h2><ul><li>Account data: name, email, password (stored only as a strong hash), two-factor settings.</li><li>Workspace data: business details, content you upload, conversations with your customers.</li><li>Usage and security data: IP address, device and browser, sign-in history, logs.</li><li>Billing data: handled by our payment providers; we never store full card numbers.</li></ul>
<h2>Why we use it</h2><p>To provide and secure the service, support you, bill you, improve the product and meet legal obligations. Where we rely on consent (for example optional marketing emails) you can withdraw it at any time.</p>
<h2>Your customers' data</h2><p>For data about your customers, you are the controller and we are your processor under our <a href="/legal/dpa">Data Processing Agreement</a>.</p>
<h2>Sharing</h2><p>We share data only with sub-processors needed to run the service (hosting, AI providers, messaging and payment providers, email delivery), under contracts that protect it. We do not sell personal data.</p>
<h2>Retention</h2><p>We keep data while your account is active. Workspace owners can set automatic deletion of old conversations. Deleted accounts are purged after a short recovery window.</p>
<h2>Your rights</h2><p>You can access, correct, export or delete your data, and object to or restrict processing. See our <a href="/legal/ndpr-gdpr">NDPR / GDPR notice</a>. Contact ${contact}.</p>
<h2>Security</h2><p>Encryption in transit and at rest for secrets, two-factor authentication, access controls and audit logs.</p>
${GOOGLE_DATA_SECTION}`,
    },
    {
      slug: 'acceptable-use',
      title: 'Acceptable Use Policy',
      body: `<p>To keep ${brand} safe and keep our channels in good standing, you must not use it to:</p>
<ul><li>send messages to people who have not opted in, or ignore opt-out requests (STOP);</li><li>send spam, phishing, malware or deceptive content;</li><li>use purchased or scraped contact lists;</li><li>promote illegal goods or services, or anything prohibited by WhatsApp's Commerce and Business policies;</li><li>harass, threaten or discriminate against anyone;</li><li>impersonate another person or business;</li><li>scan, probe or test websites you do not own or are not authorised to test;</li><li>generate sexual content involving minors, violent extremist content, or other prohibited content;</li><li>attempt to break, overload or reverse-engineer the service;</li><li>copy, clone or scrape the service, or use it (yourself or through an AI agent) to build a competing product (see our <a href="/legal/ai-use">AI &amp; Automated Access Policy</a>).</li></ul>
<p>We may suspend workspaces that break this policy, especially where channel providers or recipients complain. Report abuse to ${contact}.</p>`,
    },
    {
      slug: 'dpa',
      title: 'Data Processing Agreement',
      body: `<p>This Data Processing Agreement ("DPA") forms part of the Terms between you (the controller) and ${who} (the processor) for personal data we process on your behalf.</p>
<h2>Processing details</h2><p><strong>Subject matter:</strong> providing ${brand}. <strong>Data subjects:</strong> your customers, leads and team members. <strong>Data types:</strong> contact details, messages, call recordings and transcripts, orders and bookings. <strong>Duration:</strong> the term of your subscription plus the deletion period.</p>
<h2>Our obligations</h2><ul><li>Process data only on your documented instructions.</li><li>Ensure staff are bound by confidentiality.</li><li>Implement appropriate technical and organisational security measures.</li><li>Use sub-processors only under written terms with equivalent protections, and tell you about changes.</li><li>Help you respond to data-subject requests and data-protection impact assessments.</li><li>Notify you without undue delay after becoming aware of a personal-data breach.</li><li>Delete or return data at the end of the service.</li></ul>
<h2>International transfers</h2><p>Where data leaves Nigeria, the EEA or the UK, we rely on adequate safeguards such as standard contractual clauses.</p>`,
    },
    {
      slug: 'cookies',
      title: 'Cookie Policy',
      body: `<p>${brand} uses a small number of cookies.</p>
<h2>Essential cookies</h2><ul><li><strong>sid</strong>: keeps you signed in (session).</li><li><strong>csrf_token</strong>: protects forms from cross-site attacks.</li><li><strong>currency</strong>: remembers whether you prefer prices in Naira or Dollars.</li></ul>
<h2>Preferences stored in your browser</h2><p>We remember your cookie choice and theme (light/dark) in your browser's local storage.</p>
<h2>No advertising cookies</h2><p>We don't use advertising or cross-site tracking cookies on our website.</p>`,
    },
    {
      slug: 'ndpr-gdpr',
      title: 'NDPR / GDPR Notice',
      body: `<p>${who} processes personal data in line with the Nigeria Data Protection Act 2023 (NDPA) and Nigeria Data Protection Regulation (NDPR), the EU and UK GDPR where they apply, and US state privacy laws.</p>
<h2>Your rights</h2><ul><li>Access a copy of your data</li><li>Correct inaccurate data</li><li>Delete your data</li><li>Export your data in a portable format</li><li>Object to or restrict processing</li><li>Withdraw consent at any time</li><li>Complain to the Nigeria Data Protection Commission or your local authority</li></ul>
<h2>For businesses using ${brand}</h2><p>Workspace owners can export or delete an individual contact's data, or an entire workspace, from the dashboard, and set retention periods for conversations.</p>
<h2>Contact</h2><p>Our data protection contact: ${contact}.</p>`,
    },
    aiUsePage({ brand, email }),
  ];
}
