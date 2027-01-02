/**
 * Privacy Policy section on Google user data (Google API Services User Data Policy, Limited Use).
 * Shared by the legal seed and the migration that adds it to an existing Privacy Policy.
 */
export const GOOGLE_DATA_MARKER = 'id="google-user-data"';

export const GOOGLE_DATA_SECTION = `<h2 ${GOOGLE_DATA_MARKER}>Google user data</h2>
<p>Some features let a business connect its Google account. We only ask for the access a feature needs, only when someone at the business chooses to connect it, and they can disconnect at any time.</p>
<h3>What we access and why</h3>
<ul>
<li><strong>Google Calendar</strong> (<code>calendar.readonly</code> and <code>calendar.events</code>): when a team member connects their calendar under Bookings → Team, we read only the start and end times of the busy periods in their primary calendar for the next 60 days (free/busy information), so customers can't book a time when they are already busy. We don't read the titles, descriptions, attendees or locations of their other events. For each booking made through our service we create, update and delete one event in their calendar (customer name, service, time and booking notes), so the booking appears in their calendar. We never change or delete events we didn't create.</li>
<li><strong>Google Business Profile</strong> (<code>business.manage</code>): when a business connects its profile under Reviews, we read its locations, reviews and ratings, publish the replies the business approves or switches on, publish posts it creates, and update opening hours when it asks us to.</li>
</ul>
<h3>How we use it</h3>
<p>We use Google user data only to provide these features to the business and team member that connected it. We do not use it for advertising, we do not sell it, we do not use it to build profiles of anyone or to decide credit-worthiness, and we do not use it to develop, improve or train general artificial intelligence or machine learning models.</p>
<p>Google Calendar data is never sent to an AI provider. Open booking times, which we work out from the business's working hours, its existing bookings and the busy periods above, may be offered to customers on the booking page and by the chat assistant; they don't contain any details of calendar events. When a business asks our assistant to draft a reply to a Google review, that review's text is sent to our AI provider only to write that one draft, through an API whose terms don't allow the provider to use it for training.</p>
<p>People at our company do not read Google user data, except when the business asks us for help with a specific problem and gives permission, when it is needed for security (for example investigating abuse), or when the law requires it.</p>
<h3>Sharing</h3>
<p>We don't share Google user data with third parties, except the service providers that run our platform for us: our cloud hosting provider (servers and database) and, for review reply drafts only, our AI provider. They process it only on our instructions, under contracts that protect it. We also disclose it if the law requires. We never transfer it to advertising platforms, data brokers or information resellers.</p>
<h3>Storage and security</h3>
<p>Google user data is sent only over encrypted HTTPS (TLS) connections. It is stored on our servers, with access tokens encrypted at rest (AES-256-GCM) and used only by our servers. Each business's data is kept separate from other businesses', and only authorised staff can access our systems, with two-factor sign-in.</p>
<h3>Retention and deletion</h3>
<ul>
<li>Busy periods are kept only for the next 60 days and are replaced every time we refresh them (about every 15 minutes).</li>
<li>Access tokens are kept until the calendar or profile is disconnected.</li>
<li>When a team member disconnects Google Calendar (Bookings → Team → Disconnect calendar), we delete their tokens and busy periods straight away. Booking events already created stay in their own calendar, where they can delete them.</li>
<li>When a business disconnects its Business Profile, we delete the tokens straight away; reviews and replies already shown in its dashboard stay as part of its records until the business deletes them or its account.</li>
<li>When an account is deleted, all of its Google user data is deleted with it.</li>
</ul>
<p>You can remove our access at any time from your Google Account at <a href="https://myaccount.google.com/permissions" rel="noopener">myaccount.google.com/permissions</a>, and you can ask us to delete any Google user data we hold by contacting us (see "Your rights" above). We do this within 30 days.</p>
<h3>Limited Use</h3>
<p>Our use and transfer to any other app of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>`;
