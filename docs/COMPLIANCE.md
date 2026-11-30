# Calls, texts and lead follow-up: compliance

What the platform does automatically, and what each business is still responsible for. This is not legal
advice. Rules differ by country (TCPA/CTIA in the US, PECR/GDPR in the UK and EU, NDPA and NCC rules in
Nigeria).

## Built in

| Rule                        | How it's enforced                                                                                                                                                  | Where                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| AI disclosure               | The greeting says it's a virtual assistant (on by default), and the realtime model is told to admit it's an AI if asked.                                           | Receptionist → Settings            |
| Call recording notice       | "This call may be recorded." plays **before** recording starts. Recording can be turned off.                                                                       | Settings → Record calls            |
| Do-not-contact list         | No automatic texts or calls, ever. Numbers and emails can be added in bulk.                                                                                        | Receptionist → Leads               |
| STOP / opt-out              | STOP, UNSUBSCRIBE, CANCEL, END and QUIT (plus admin-defined words) opt the number out on that channel. START opts back in.                                         | Phase 5 keywords                   |
| Quiet hours                 | Default 21:00–08:00 in the **recipient's** time zone (country code; area code for US/Canada). Messages are scheduled for when the window ends, not dropped.        | Settings → Quiet hours             |
| Consent records             | Hosted forms need a ticked consent box with your wording. Each grant is stored per channel with time, wording, source and IP.                                      | `consents` table, contact timeline |
| Marketing vs. transactional | Speed-to-lead replies and text-backs answer someone who contacted you (transactional). Anything promotional needs recorded marketing consent (Campaigns, Phase 8). | `canContact()`                     |
| Data minimisation           | Healthcare workspaces can turn on "don't store medical details". Transcripts follow the workspace retention setting.                                               | Settings                           |

## The business's responsibility

- **US texting:** register for A2P 10DLC or toll-free verification (Channels → SMS registration) before
  sending at volume. Unregistered traffic is filtered by carriers.
- **US calls to leads (AI calls them too):** under the TCPA, automated or AI-voice calls to mobiles need
  prior express consent, and **written** consent for marketing. Only turn on "AI calls them too" for
  forms that collect it, and keep the consent wording accurate.
- **Recording consent:** some US states (e.g. California, Florida, Illinois, Pennsylvania, Washington)
  need all parties' consent. Keep the recording notice on.
- **Facebook and Google lead forms:** your ad's privacy policy and consent text are configured in those
  platforms. Make sure they mention follow-up by phone and SMS.
- **Requests to delete data:** use Contacts → GDPR erase (Phase 4). It removes the contact, their
  messages and call transcripts.
