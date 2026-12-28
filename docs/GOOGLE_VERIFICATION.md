# Getting the Google app verified

Google must verify the platform's Google sign-in app before businesses can connect **Google Calendar**
(Bookings → Team) and **Google Business Profile** (Reviews). Until then, anyone who isn't a test user sees
"Access blocked". See D-184.

Google's console changes often: if a screen below is named differently, follow what the console shows.

## Before you record

1. Google Cloud Console → **Google Auth Platform** (or "OAuth consent screen") → **Branding**:
   - App name: the platform's name exactly as it appears on the site (zatai.com.ng).
   - Logo: the same logo the site uses.
   - Support email, developer contact email.
   - Home page `https://zatai.com.ng`, privacy policy `https://zatai.com.ng/legal/privacy`, terms
     `https://zatai.com.ng/legal/terms`.
   - Authorised domain: `zatai.com.ng`.
2. Google Search Console: verify `zatai.com.ng` with the **same Google account** that owns the Cloud project.
3. **Data access** (scopes): add exactly these three, nothing else:
   - `https://www.googleapis.com/auth/calendar.events`
   - `https://www.googleapis.com/auth/calendar.readonly`
   - `https://www.googleapis.com/auth/business.manage`
4. **Audience → Test users**: add the Google account you'll record with.
5. In our admin: **Admin → Settings → Integrations → Google**, put that same email in **Testers who still see the Google buttons**. The two
   connect buttons now show for you on the live site.
6. Prepare a real business to record in (your own workspace is fine) with:
   - one service and one team member under **Bookings**;
   - a Google account that manages a real Google Business Profile, ideally with a few reviews.
7. Check the privacy page shows the **"Google user data"** section (`/legal/privacy#google-user-data`).
   Google's reviewers read it.

## What to write for each permission ("How will the scopes be used?")

**calendar.events**

> When a team member chooses "Connect Google Calendar" on the Bookings → Team page, we create, update and delete
> a calendar event each time one of their customers books, moves or cancels an appointment through our service.
> The event contains only the booking details: customer name, service, date and time, and booking notes. We only
> change events we created ourselves.

**calendar.readonly**

> We read the start and end times of the team member's existing calendar events so customers can't book a time
> when that person is already busy. We use only the busy times; we don't show, store or use the titles or details
> of other events. Without this, double bookings happen.

**business.manage**

> When a business owner chooses "Connect Google" on the Reviews page, we read their Business Profile locations,
> reviews and ratings so they can see and answer reviews in one place. We publish only the review replies the owner
> writes, approves, or explicitly switches on to be sent automatically; posts the owner creates; and opening hours
> when the owner changes them on our hours screen. We never delete reviews or change anything without the owner's
> action, and the owner can disconnect at any time.

**Limited Use statement** (Google asks for this; put it in the justification box and keep it on the privacy page):

> Our use and transfer of information received from Google APIs adheres to the Google API Services User Data
> Policy, including the Limited Use requirements. Google user data is used only to provide the features described
> above to the business that connected its account. It is not sold, not used for advertising, and not used to
> train AI models.

## The demo video (what to screen record)

**Format:** one unbroken screen recording, 3 to 5 minutes, on a computer browser (not a phone). English, with
your voice or on-screen captions explaining each step. Upload it to YouTube as **Unlisted** and paste the link.

Google reviewers check four things. Make sure each is clearly visible:

1. **The address bar shows `zatai.com.ng`** throughout: it proves this is the real, live app.
2. **Google's consent screen** shows the **app name** and the permissions being asked for. Slow down here.
3. The **OAuth client ID** in the consent screen's address bar matches the one in your submission. Zoom in or
   pause for a second on it.
4. **Each permission being used** in the app, in the same way your text above says.

### Script

Say the lines in quotes (or show them as captions). Move slowly; pause about 2 seconds on each important screen.

**Part 1: Introduction (about 20 seconds)**

1. Open `https://zatai.com.ng` (home page).
   "This is [platform name], a customer service and booking tool for small businesses. I'll show how a business
   connects Google Calendar and Google Business Profile, and how each permission is used."
2. Scroll to the footer, click **Privacy Policy**, scroll to **Google user data**.
   "Our privacy policy explains what Google data we use and why."

**Part 2: Google Calendar (about 1.5 to 2 minutes)**

3. Sign in to the dashboard. Open **Bookings → Team**.
   "A team member connects their own calendar so bookings go into it and customers can't book busy times."
4. Click **Connect Google Calendar** on a team member.
5. Google's sign-in opens. Choose the test Google account.
6. **On the consent screen: stop.** Zoom in on the app name and the two calendar permissions. Click the address bar
   or zoom so the `client_id=…` part is readable.
   "Google shows our app name and asks for access to create and view calendar events."
7. Tick the permission boxes if Google shows them, then click **Continue / Allow**.
8. Back in the dashboard, the team member shows the connected calendar.
   "The calendar is connected."
9. **Show calendar.readonly being used:** in a second tab, open Google Calendar for that account and add an event
   tomorrow at, for example, 10:00–11:00 called "Busy". Go back, open the public booking page (**Bookings →** your
   booking link, `/book/your-business`), pick that service and tomorrow.
   "The 10 o'clock slot is not offered, because we read that this person is busy then. We only use the busy
   times, not what the event says."
10. **Show calendar.events being used:** book a free slot on that booking page with a test name.
    Switch to the Google Calendar tab and refresh: the booking appears as a new event. Open it.
    "Our app created this event with the booking details."
11. Back in the dashboard, open **Bookings**, cancel (or move) that booking. Refresh Google Calendar: the event is
    gone (or moved).
    "When a booking is cancelled or moved, we update or remove only the event we created."
12. On **Bookings → Team**, show the **Disconnect calendar** button.
    "The team member can disconnect at any time."

**Part 3: Google Business Profile (about 1.5 to 2 minutes)**

13. Open **Reviews**. Find the Google Business Profile card and click **Connect Google**.
    "A business owner connects their Google Business Profile to answer reviews in one place."
14. Choose the Google account that manages the business profile.
15. **On the consent screen: stop again.** Zoom on the app name, the Business Profile permission and the
    `client_id` in the address bar. Click **Allow**.
16. Back in the dashboard, pick the business location if asked.
    "We read the business's locations, reviews and ratings." Show the list of Google reviews.
17. Open one review, show the drafted reply, edit a word, click to post it.
    "The owner reviews the reply and posts it. We only publish replies the owner approves or chooses to send
    automatically." In another tab, open the business on Google Maps and show the reply is there.
18. Show **Post to Google**: write a short post and publish. "Owners can publish updates to their profile."
    (Optional: open **Opening hours on Google**, change one day, save.) "And update opening hours when they choose."
19. Show the **Disconnect** button on the card.
    "The owner can disconnect at any time, and we stop accessing their profile."

**Part 4: Close (about 10 seconds)**

20. "That's every Google permission our app uses. Thank you."

### Avoid

- Cutting or editing the video in the middle of the sign-in and consent steps: reviewers want to see it in one go.
- Using a demo or test calendar instead of a real Google account: the real consent screen must be shown.
- Showing other people's private data (blur customer phone numbers and emails if they appear).
- Asking for or showing any permission that isn't in the list above.

## After submitting

- Google emails questions to the developer contact: answer them in the same thread, usually within days.
- **Business Profile API access** is a separate request: Google's "Business Profile API access" form for the same
  Cloud project. Until it's approved, review and profile calls fail even with a verified app.
- When both are approved: **Admin → Settings → Integrations → Google**, switch on **Google Calendar** and
  **Google Business Profile** for everyone. You can leave the Testers list as it is.
