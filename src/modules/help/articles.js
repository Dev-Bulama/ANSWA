/**
 * Help centre articles (Phase 11): plain-language, step-by-step setup guides for non-technical owners.
 *
 * One source for the in-app Help page, the public /guide pages and docs/GETTING_STARTED.md
 * (`npm run docs:guide`). `{brand}` is replaced with the platform name at render time: the brand is
 * never hardcoded. `app` is the dashboard path the "Open it" button goes to (relative to the
 * workspace). `video` is a key the admin can attach a video to (Admin → Help & guides).
 */

export const CATEGORIES = [
  ['start', 'Getting started'],
  ['channels', 'Talk to customers everywhere'],
  ['sell', 'Sell and get paid'],
  ['grow', 'Grow your business'],
  ['manage', 'Run your account'],
  ['help', 'Fixing problems'],
];

export const ARTICLES = [
  // ---------------- getting started ----------------
  {
    slug: 'create-account',
    category: 'start',
    title: 'Create your account and set up your business',
    summary:
      'Sign up, tell {brand} about your business and get your AI assistant in about 5 minutes.',
    minutes: 5,
    video: 'create-account',
    app: 'onboarding',
    steps: [
      'Go to the website and click **Start free**. Enter your name, email and a password (at least 10 characters). No card is needed.',
      'Check your email and click **Confirm email**. If you don’t see it in 2 minutes, look in Spam or Promotions, or click **Resend email** on the yellow bar in your dashboard. You can set up for 2 days without confirming; after that, changes wait until you confirm.',
      'The setup wizard opens. Type your **business name**, pick your **industry** and your **country** (this sets your currency and time zone).',
      'If you have a website, paste its address (for example `www.mybusiness.com`). {brand} reads it and learns your products, prices, opening hours and FAQs. No website? Skip it: you can type the details instead.',
      'Check the answers your assistant suggests. Edit anything that is wrong, then click **Looks good**.',
      'Choose how customers will reach you: website chat, WhatsApp, a shareable chat link or a QR code. You can add more later.',
      'Finish the wizard. Your assistant is live. Try it yourself (AI assistant → **Test your bot**) before you share it.',
    ],
    tips: [
      'Use your real business email so customers’ receipts and your alerts reach you. Temporary inboxes (like 10-minute mail) can’t be used to sign up.',
      'You can run several businesses from one login: use the business switcher at the top left.',
      'Finish setting up within 30 days of signing up. Accounts that never set up their assistant get a few reminder emails and a bar at the top of the dashboard, then are deleted to keep your details safe. Finishing the setup wizard, training your assistant, adding a product or connecting a channel keeps your account.',
      'To sign in with a different email, open **Settings → My profile → Change email**, enter the new address and your password, then click the link we send to the new address.',
    ],
  },
  {
    slug: 'train-assistant',
    category: 'start',
    title: 'Teach your assistant about your business',
    summary:
      'Add your website, documents and questions so the AI answers like your best staff member.',
    minutes: 10,
    video: 'train-assistant',
    app: 'bots',
    steps: [
      'Open **AI assistant** in the left menu and click your assistant.',
      'On the **Knowledge** tab click **Add knowledge**: add more website pages, or upload a price list, menu or brochure (PDF, Word, Excel, text), or paste any text.',
      'On the **Q&A** tab click **Add Q&A** for questions people ask a lot, e.g. “Do you deliver to Abuja?” → “Yes, in 2–3 days for ₦3,500.” Short, exact answers work best.',
      'On the **Settings** tab choose the tone (friendly, formal), the language(s) and what the assistant should never do (for example “never promise a refund”).',
      'On **Test your bot**, ask the questions your customers ask. If an answer is wrong, click **Correct this answer**: the correction is saved for next time.',
      'Every week, open the **Unanswered** tab. These are things customers asked that the AI couldn’t answer. Click **Add answer**, type it once, and it’s learned.',
    ],
    tips: [
      'Your products, services and opening hours are taught automatically when you add them in Orders and Bookings.',
      'The assistant hands the chat to a person when it isn’t sure. You get an alert.',
    ],
  },
  {
    slug: 'website-chat',
    category: 'start',
    title: 'Put the chat bubble on your website',
    summary: 'Copy one line, or use our WordPress plugin, Wix, Shopify or Squarespace guide.',
    minutes: 5,
    video: 'website-chat',
    app: 'channels',
    steps: [
      'Open **Channels** and click **Customise & install** on Website chat.',
      'Choose your colours, the welcome message and where the bubble sits. The preview on the right shows exactly what visitors see.',
      'In the install section pick your website builder. On **WordPress**, click **Download WordPress plugin** and upload it in Plugins → Add new. For Wix, Shopify or Squarespace follow the steps shown.',
      'For “Any website”: click **Copy code**, then paste it just before `</body>` on every page (or in your site’s “custom code / footer scripts” box).',
      'Click **Check my site**. When it says **Installed ✓**, open your website and send a test message.',
    ],
    tips: [
      'No website? Share your **chat link** or print the **QR code** from the same page. It works on any phone.',
      'Under **Allowed websites** you can stop other sites from using your chat bubble.',
      'Customers can tap the microphone to send a voice note, like on WhatsApp. The assistant answers what they said (by default with a voice note of its own, words written underneath; change this under **Reply with a voice note**. The same setting answers WhatsApp voice notes with one, followed by the words), and you can play the recording in the **Inbox**. Turn voice notes off in the chat settings if you prefer.',
    ],
  },
  // ---------------- channels ----------------
  {
    slug: 'whatsapp',
    category: 'channels',
    title: 'Connect WhatsApp',
    summary: 'Let the AI answer your WhatsApp Business number, day and night.',
    minutes: 10,
    video: 'whatsapp',
    app: 'channels',
    steps: [
      'Open **Channels** and click **WhatsApp**.',
      'Choose **Connect with Facebook** (recommended). A Meta window opens: log in with the Facebook account that manages your business.',
      'Pick or create your **Business portfolio**, then enter the phone number you want to use. It must be able to receive an SMS or a call for the code.',
      'Type the 6-digit code Meta sends. When the window closes, your number shows **Connected**.',
      'Send “Hi” to your number from another phone. The AI answers within seconds.',
      'Optional: under **Message templates**, create templates for reminders and order updates. WhatsApp needs approved templates for messages sent more than 24 hours after the customer last wrote.',
    ],
    tips: [
      'A number already used in the WhatsApp Business app usually has to be removed from the app first; the connect window tells you.',
      'Use **Simulator** on the channel page to test without a real phone.',
      'Meta charges per conversation for some messages. The fee estimator on the channel page shows the cost per country.',
      '**Two (or more) WhatsApp Business numbers?** Yes, even on the same phone (dual SIM or “dual apps”). Connect each number on its own: **Channels → WhatsApp** again for the second one. Each number can use its own assistant (for example one for the shop and one for the salon) or share one, and all chats arrive in the same **Inbox**. Each number counts as one channel on your plan; **Billing** shows how many your plan includes.',
    ],
  },
  {
    slug: 'other-channels',
    category: 'channels',
    title: 'SMS, Telegram, LINE, Viber, TikTok, email and your chat link',
    summary: 'Reach customers who don’t use WhatsApp or your website.',
    minutes: 5,
    app: 'channels',
    steps: [
      '**Telegram:** open Telegram, talk to @BotFather, send `/newbot`, follow the steps and copy the token. In **Channels → Telegram**, paste it and click **Connect**.',
      '**LINE:** in the LINE Developers console, open your Official Account’s Messaging API channel. Copy the **Channel secret** (Basic settings) and issue a **Channel access token** (Messaging API). In **Channels → LINE**, paste both and click **Connect**: we set the webhook. Turn off LINE’s own auto-response messages so only your assistant replies.',
      '**Viber:** in the Viber Admin Panel, open your bot and copy its token. In **Channels → Viber**, paste it and click **Connect**. (Viber now asks businesses for a commercial agreement before creating new bots.)',
      '**SMS (quickest):** in **Channels → SMS**, choose **Send SMS through us** and click **Turn on SMS**. No SMS account or API key: texts count against your plan’s SMS allowance. Type your business name (3–11 letters) to ask for your own sender name; until it is approved (usually 1–3 working days) customers see ours.',
      '**Ran out of plan SMS?** Open **Campaigns → Bulk SMS** and buy an **SMS credits** pack (owners and admins). Credits never expire and are used only after your monthly plan SMS run out.',
      '**SMS with your own account:** pick Termii, Africa’s Talking or Twilio instead, paste the API key from their dashboard and your sender ID, then click **Test**.',
      '**Chat link & QR:** in **Channels → Website chat → Share**, copy your link (put it in your Instagram bio, Google profile or flyers) or download the QR code for your shop counter.',
      '**Email:** set up **Business email** (see that guide) and emails to your address appear in the same Inbox, with AI replies if you want them.',

      '**TikTok:** the AI can’t answer TikTok messages yet. TikTok only opens messaging to a few approved partner companies. Meanwhile, put your WhatsApp link or your chat link in your TikTok bio and pin a comment like “Message us on WhatsApp”: those chats are answered by the AI. Instagram and Facebook messages and comments are already supported (**Channels → Instagram / Messenger**).',
    ],
  },
  {
    slug: 'inbox',
    category: 'channels',
    title: 'Answer customers from the Inbox',
    summary: 'See every chat in one place and take over from the AI with one click.',
    minutes: 4,
    video: 'inbox',
    app: 'inbox',
    steps: [
      'Open **Inbox**. Every conversation from every channel is here, newest first.',
      'Chats marked **Needs you** are ones the AI handed over. Click one to read it.',
      'Click **Pause AI** to stop the AI in that chat and type your reply. Click **Resume AI** when you’re done.',
      'Use **Saved replies** for answers you send often, and the AI **Suggest** button to draft a reply you can edit.',
      'Assign chats to teammates with **Assign**, and close them with **Close** when solved.',
      'Install the dashboard on your phone: open it in Chrome/Safari and choose **Add to Home screen**, then allow notifications.',
    ],
  },
  {
    slug: 'receptionist',
    category: 'channels',
    title: 'Get an AI phone receptionist',
    summary:
      'Never miss a call: the AI answers, books, takes messages and texts back missed callers.',
    minutes: 10,
    video: 'receptionist',
    app: 'receptionist',
    steps: [
      'Open **AI Receptionist** and click **Get your AI phone line**. Choose your country; we give you a number in one click.',
      'Or keep your existing number: follow the **Forward my calls** guide for your network (e.g. dial the forwarding code on your phone).',
      'Open **Settings**: set your opening hours, greeting, what the AI may do (book, take messages, transfer to you) and the number to transfer urgent calls to.',
      'On a Voicebip line, pick the **Phone voice** in **Settings** (Nigerian accents are listed first). Each line keeps one voice for every call; with **Default voice** we choose a Nigerian female voice for you.',
      'Click **Test call** to talk to your receptionist from your browser before real customers do.',
      'After each call you get a summary, the recording (if enabled) and any booking or lead it captured, in **Calls**.',
      '**WhatsApp calls:** open **Channels → your WhatsApp number → Calls** and click **Turn on WhatsApp calls**. Customers who tap the call button in your WhatsApp chat reach the AI receptionist. If your number isn’t linked yet, you get a short setup link first. WhatsApp needs your number to be allowed at least 2,000 business messages a day.',
      'To return a call, open it in **Calls** and use the **Call back** card: **Connect me to them** rings your phone first and then the customer, from the same business number they called; **Let the assistant call** has the AI call them back for you.',
    ],
    tips: [
      'Turn on **Missed-call text-back** so anyone the AI couldn’t reach gets an SMS or WhatsApp right away.',
      'In Nigeria and already on Voicebip? In **Get your AI phone line**, click **Use my own Voicebip**, paste your API key and get a +234 line billed to your Voicebip account. It doesn’t use your plan’s lines or minutes.',
      'Want customers to keep calling the number you already have? Get an AI line, then forward the calls you don’t answer to it with the codes under **Keep your number: forward it** (pick an AI line in your own country so forwarding stays a local call). If your number is already on Twilio, the assistant can answer it directly: **Use my own Twilio → A number I already have**.',
      'Outside the countries we have numbers for (the dialog says so), or already on Twilio? Click **Use my own Twilio**: sign in at console.twilio.com, upgrade the account and add credit, then copy the **Account SID** and **Auth Token** from the Console home page and paste them. Pick **A number I already have** (we point it at your assistant; releasing it later only unhooks it) or **A new number** in your country. Twilio bills you directly, and these lines don’t use your plan’s lines or minutes. If Twilio asks for your address or ID first, add it under **Phone Numbers → Regulatory Compliance** in Twilio.',
    ],
  },
  {
    slug: 'ai-phone-calling',
    category: 'channels',
    title: 'Activate phone calling with AI (ElevenLabs voice)',
    summary:
      'A natural-sounding AI voice answers your business line and can call customers. Use our number or connect your own phone provider.',
    minutes: 5,
    app: 'receptionist/numbers',
    steps: [
      'First give the AI something to say: create an assistant in **Bots & Training** and add your prices, hours and FAQs. Add a transfer number in **Receptionist → Settings** if you want calls passed to a person.',
      'Open **AI Receptionist** and press **Activate phone calling with AI**. The dialog shows what is ready and what is missing.',
      'Choose **Use our phone line** (we give you a number from our stock) or **Connect my own provider** (6X Communications, FlyNumber, CloudyVoice or any SIP provider you already pay).',
      'For your own provider, enter your number and the SIP details from your provider’s panel (host, username, password). Press **Test connection** to check we can reach it.',
      'Optionally add your mobile number: we ring it at the end so you hear your AI.',
      'Press **See prices**. You see the monthly number price, the price per minute for answered and outgoing calls, any verification the provider needs, and what is taken from your call wallet now. Nothing is set up or charged until you press **Approve and set up**.',
      'Watch each step finish: AI agent, number, connection, line and the test call.',
      'Own provider only: in your provider’s panel, send calls for your number to the SIP address shown on the line (it looks like sip:+234…@sip.rtc.elevenlabs.io).',
    ],
    tips: [
      'Our lines are prepaid from your **call wallet**: the number’s month is taken in advance and each call is charged per started minute. When the wallet is empty the AI stops answering on that line until you top up. You are never billed on credit.',
      'With your own provider, they bill you for the number and the call; {brand} charges only the AI minutes (or nothing, if you use your own ElevenLabs key).',
      'Use **Call with AI** on the same page to have the AI ring a customer. Do-not-call lists, STOP replies and quiet hours are checked first.',
      'Every call shows in **Calls** with the transcript and a summary. Bookings, messages and leads the AI took are saved like any other call.',
      'The AI looks up answers in your assistant’s knowledge during the call, so new training counts at once. Changes in **Receptionist → Settings** (greeting, transfer number) are sent to the AI agent automatically.',
    ],
  },
  // ---------------- sell ----------------
  {
    slug: 'products',
    category: 'sell',
    title: 'Sell products in the chat',
    summary: 'Add products once; the AI shows them, takes orders and sends payment links.',
    minutes: 10,
    video: 'products',
    app: 'orders/products',
    steps: [
      'Open **Orders → Products** and click **Add product**. Add a name, price, photos and a short description.',
      'Sizes or colours? Add **Options** (e.g. Size: S, M, L) and set a price or stock for each.',
      'Have many products? Click **Import** and upload a spreadsheet (CSV), or paste your website or Shopify address to copy them in.',
      'Sell on WordPress (WooCommerce)? Click **Import → WordPress / WooCommerce**, type your website address and click **Connect with one click**, then **Approve** on the WooCommerce screen that opens (or paste a Read-only API key from WooCommerce → Settings → Advanced → REST API). Every product with its sizes, prices, stock and pictures, your customers (tagged *WooCommerce* in Contacts) and your past orders are copied here, and kept in sync every 3 hours.',
      'Open **Orders → Delivery & shop** to set delivery areas and fees, pickup, and whether you accept pay on delivery.',
      'That’s it: when a customer asks “do you have…?”, the AI shows product cards with **Buy** buttons and sends a checkout link.',
      'New orders appear in **Orders** and you get an alert. Change the status (Confirmed → Shipped → Delivered); the customer is told automatically.',
    ],
    tips: [
      'Your shop also has its own page (link in **Orders → Delivery & shop**) to share anywhere.',
      'Copied WooCommerce orders show their store number (search for it in **Orders → All**). They are history only: customers get no messages about them, and they don’t count as sales made by the assistant.',
      'WooCommerce stays your main shop: changes you make here are not sent back to your website. Products you delete here stay deleted on the next sync.',
    ],
  },
  {
    slug: 'online-store',
    category: 'sell',
    title: 'Set up your online store with AI',
    summary:
      'One click puts your products on your own store page with your name and logo, ready for ads and social links.',
    minutes: 3,
    app: 'orders/products',
    steps: [
      'Add your products first (**Orders → Products**), or import them.',
      'Click **Set up my store with AI**. Upload your logo, pick a brand colour, choose which **chat assistant** answers shoppers on the store, and type a name or tagline if you want: anything you leave empty, the AI writes from your business and products.',
      'Click **Set up my store**. Every product goes on the store and customers can buy and pay straight away.',
      'Click **Copy link** and use it in Google Ads, Instagram and Facebook bios, WhatsApp status and anywhere else.',
      'Products you add later show **Not on store yet** and the card says how many are waiting. Click **Sync recently added products** to put them on the store, or switch on **Add new products to the store automatically**.',
    ],
    tips: [
      'The same card is on **Website builder**, so a website page and your store work together.',
      'Click **Edit store** to change the name, logo, colour, welcome text or chat assistant at any time.',
      'Every product has its own page with the full description and all photos. Open the product and click **Copy product link** or **Share on WhatsApp** to use it in an ad or a status post.',
      '**Just starting?** On **Orders → Products**, click **Try sample products** to add 12 ready-made products with categories, prices, descriptions and pictures for your kind of business, and see how your store looks. Edit any of them to make them yours. Click **Remove samples** to clear the ones you didn’t edit.',
      'Your store looks like a big online marketplace: a search bar and cart at the top, a menu of your categories, **Top deals** (products with an old price), **New arrivals**, **Top rated**, then every product with sorting by price, newest or rating. Give a product an **old price** (compare-at) to show it as a deal with its % off.',
      'Shoppers can search your store by name or description, and each product page suggests others under **You may also like** (same category first).',
      '**Product reviews:** once a customer has paid, their order page asks them to rate each item (1 to 5 stars and a comment). Reviews show on the product page with the average, and stars appear on your store. Only buyers can review, so every review is real. When you mark an order **Completed**, the customer’s message includes the link.',
      'See and answer them under **Reviews → Products**: reply (your reply shows under the review), hide one that breaks your rules, or switch on **Check reviews before they show**. Low ratings are never hidden automatically.',
      'Not everything should go in a cart. In each product, **How customers get it** chooses the button: **Add to cart** (pay online), **Ask about this** (they message you on WhatsApp or chat: good for property, cars, made-to-order and price on request) or **Book an appointment** (opens your booking page). Automatic picks Ask about this for listings and anything without a price.',
      'Need a break? Switch off **Store open to customers**: visitors see “closed for now”, and orders started in chat still work.',
      '**Delete store** removes the store’s name, logo and product list. Your products, orders and customers stay, and you can set the store up again any time.',
    ],
  },
  {
    slug: 'books-downloads',
    category: 'sell',
    title: 'Sell books: paperback, eBook and audiobook',
    summary:
      'Sell one book in several formats. Downloads unlock after payment; paperbacks are delivered.',
    minutes: 4,
    app: 'orders/products',
    steps: [
      'Add a product for the book. In **Options**, click **Sell as a book** to add Paperback, eBook and Audiobook (remove any you don’t sell).',
      'Set a price for each format and click **Save**.',
      'In the **Download** column, upload the eBook file (PDF, EPUB or MOBI) and the audiobook (MP3, M4A or a ZIP of chapters). Up to 100 MB each.',
      'Paperback and hardcover orders ask for a delivery address as usual. eBook or audiobook-only orders skip it.',
      'Once paid, the buyer gets a download link in the chat and on their order page. Each file can be downloaded up to 10 times; click **Reset downloads** on the order if they need more.',
    ],
    tips: [
      'Selling a course, template or other file? Set the product type to **Digital** and upload the file the same way.',
    ],
  },
  {
    slug: 'restaurants',
    category: 'sell',
    title: 'Restaurants and food vendors: kitchen hours, table orders and the kitchen screen',
    summary:
      'Take food orders only while the kitchen is open, tell customers when food is ready, let guests order from their table, and cook from one screen.',
    minutes: 5,
    app: 'orders/settings',
    steps: [
      'Set your business type to **Restaurant, eatery & food vendor** as the **Industry** in **Settings → Business profile** (bakeries work too). Add your dishes as products with prices and photos.',
      'Go to **Orders & Products → Delivery & shop**. In **Restaurant & kitchen**, switch on **Only take orders when the kitchen is open** and set your hours. Outside them the shop and your assistant tell customers when you open.',
      'Enter your **Cooking time** and **Delivery time** in minutes. Customers see “Ready in about 25 minutes” or “Delivery in about 45 minutes” when they pay and when you start cooking.',
      'Switch on **Order from the table**, enter how many tables you have and click **Save**. Download each table’s QR code from **Table QR codes**, print it and put it on the table. Guests scan, order and pay (or pay at the table if you allow pay on delivery).',
      'Open **Orders & Products → Kitchen** on a tablet or screen in the kitchen. New orders ring. Tap **Start cooking**, then **Ready** or **Out for delivery**, then **Done**. The customer gets a message at each step.',
    ],
    tips: [
      'Your assistant follows restaurant rules: it only offers dishes and prices from your menu, asks delivery, pickup or eat-in, and never promises a dish is safe for an allergy unless your menu says so.',
      'Take table reservations too: in **Bookings → Services**, click **Fill in for me** to start with “Table for 2”, “Table for 4” and group tables.',
      'You and your team can still add an order by hand when the kitchen is closed.',
      '**Add your menu from a photo:** go to **Orders & Products → Products → Import → Menu photo**, take a photo of each menu page (straight on, good light) or upload them. The AI writes down every dish, price, section and size; check the list, fix any price, untick what you don’t sell and click **Add**. Dishes with sizes (e.g. small/large) get a size choice; dishes with no price are saved as drafts.',
      '**Kitchen printer (prints by itself):** a Star printer with CloudPRNT or an Epson printer with Server Direct Print. In **Delivery & shop → Kitchen printers**, click **Add a printer**, copy its address, open the printer’s web page (type its IP address in a browser on the same Wi-Fi) and paste the address in CloudPRNT or Server Direct Print. Click **Test print**. Every new paid or pay-on-delivery order then prints, even with no screen open.',
      '**Any other printer:** connect it to the kitchen computer or tablet, open **Kitchen** and switch on **Print new orders here**, or tap the printer button on a ticket. Chrome asks before each print; start Chrome with `--kiosk-printing` to print without asking.',
    ],
  },
  {
    slug: 'payments',
    category: 'sell',
    title: 'Get paid online (Paystack, Flutterwave, Stripe, PayPal)',
    summary:
      'Connect your payment account so customers pay by card, transfer or USSD from the chat.',
    minutes: 5,
    video: 'payments',
    app: 'settings/payments',
    steps: [
      'Open **Settings → Payments**.',
      'Pick your provider: **Paystack** or **Flutterwave** (Africa), **Stripe** (USA, UK, Canada, Europe) or **PayPal** (dollars, pounds, euros and other foreign currencies; PayPal doesn’t take naira).',
      'For **PayPal**: you need a PayPal Business account that can receive payments. Sign in at developer.paypal.com → **Apps & Credentials** → create an app, then paste its **Client ID** and **Secret** here and pick **Live** (or **Sandbox** to test). We set up payment notifications for you.',
      'In your provider’s dashboard go to **Settings → API Keys** and copy the **secret key** (and public key if asked). Paste them here and click **Connect**.',
      'Copy the **webhook URL** we show and paste it in your provider’s webhook settings, so payments are confirmed instantly.',
      'Want to try first? Use your provider’s **test keys** (the page shows **Test mode**), place an order on your shop, then switch to live keys. Money goes straight to your own account; we never hold it. Orders paid with test keys are marked **TEST payment**, and airtime, data and other automatic deliveries wait for your team.',
      'Every payment is double-checked with your provider before an order is marked paid: if the amount, currency or reference doesn’t match (for example someone tampered with the payment link), the order stays unpaid and you get a **Payment refused: possible fraud** alert. Don’t send anything until you see the money in your provider’s dashboard.',
      'Optional: turn on **Payment alerts** so your phone rings or beeps the moment a customer pays.',
    ],
  },
  {
    slug: 'tokens-airtime',
    category: 'sell',
    title: 'Automate your token, airtime, data and TV sales',
    summary:
      'For businesses that sell recharge: customers send a meter or phone number in chat, pay you, and your own VTpass account delivers automatically. {brand} doesn’t sell recharge itself.',
    minutes: 5,
    video: 'tokens-airtime',
    app: 'orders/settings',
    steps: [
      'Create a free account at VTpass and fund your wallet (this is what tokens are bought from).',
      'In VTpass go to **Profile → API Keys** and copy the **API key**, **public key** and **secret key**.',
      'In {brand}, open **Orders → Delivery & shop → Tokens, airtime & data**, click **Connect VTpass**, paste the three keys and click **Check & connect**.',
      'A list of everything you can sell opens by itself: every electricity company, airtime and data for each network, DStv, GOtv and more, with live prices.',
      'Untick what you don’t want, edit names and your **service charge** (your profit per sale), then click **Add products**.',
      'Done. When a customer writes “I want ₦5,000 token for my meter”, the AI checks the meter name, sends a payment link, and delivers the token in the same chat as soon as they pay.',
    ],
    tips: [
      'After each delivery the customer gets a picture receipt in the chat. On the order page you can **View receipt** or **Send receipt again**; if the picture couldn’t be made, the order timeline says why and a PDF receipt link is sent instead.',
      'Keep your VTpass wallet funded. If it runs low, orders wait for your team and you get an alert.',
      'No VTpass yet? Choose **delivered by my team** and type the token on the order page yourself.',
      'Want more later (a new network or TV plan)? Click **Fill my products from VTpass** again: products you already have are marked and skipped.',
    ],
  },
  {
    slug: 'bookings',
    category: 'sell',
    title: 'Take bookings and appointments',
    summary: 'Customers book in chat or on your booking page; reminders cut no-shows.',
    minutes: 10,
    video: 'bookings',
    app: 'bookings/services',
    steps: [
      'Open **Bookings → Services** and tap **Fill in for me**: your assistant drafts your services (length, price, deposit) and opening hours from what it knows about your business. Change anything, untick what you don’t offer, then save. Or add them one by one (e.g. “Haircut, 45 min, ₦8,000”).',
      'Open **Bookings → Team** to add staff and their working hours (or just yourself). **Fill in for me** drafts each person’s days and the services they do from your business info (for example a staff rota you trained the assistant on); adjust before saving.',
      'In **Bookings → Settings** choose how far ahead people can book, a deposit (optional) and the cancellation rule.',
      'Connect **Google Calendar** if you use it, so you never get double-booked.',
      'Customers can now say “Can I book for Saturday?” in any chat, or use your booking page link. They get reminders 24 h and 2 h before.',
    ],
  },
  // ---------------- grow ----------------
  {
    slug: 'campaigns',
    category: 'grow',
    title: 'Send WhatsApp, SMS and email campaigns',
    summary: 'Announce offers to the right customers and see how much they sold.',
    minutes: 8,
    video: 'campaigns',
    app: 'campaigns/new',
    steps: [
      'Open **Campaigns → New campaign**.',
      'Choose the channel (WhatsApp, SMS, email) and who receives it: everyone, a tag, or a filter like “bought in the last 90 days”.',
      'Write your message (or let the AI write it). Add the customer’s first name with the variables button to personalise it.',
      'Look at the **preview** and the **cost estimate**, then send now or schedule it.',
      'After sending, the report shows deliveries, replies, clicks and the sales that came from it.',
    ],
    tips: [
      'Just want to text a list of numbers? Open **Campaigns → Bulk SMS**: paste numbers, **Import a file (CSV or TXT)**, pick numbers **From the Growth Agent**, or send to a tag or all contacts. You see the number of texts and credits before you send, and **Wait for daytime** holds night-time sends until morning.',
      'Only people who agreed to hear from you are messaged, and every message has an easy opt-out, as the law requires.',
    ],
  },
  {
    slug: 'sms-agent',
    category: 'grow',
    title: 'Send to very large lists with the SMS agent',
    summary:
      'One message to thousands or millions of numbers, spread out in batches and tracked by the agent.',
    minutes: 4,
    app: 'campaigns/sms-agent',
    steps: [
      'Open **Campaigns → SMS agent** and click **New send**. (It comes with the yearly Growth and Pro plans.)',
      'Write the message. Write {name} to put in each person’s first name. Press **Improve with AI** for shorter, clearer versions that fit in one SMS page, then **Use this** on the one you like.',
      'Add the numbers: upload a CSV or text file (one number a line, or “phone, name”), paste them, or add your contacts who agreed to texts. Big files upload in pieces by themselves and duplicates are removed.',
      'Choose the pace: a number of texts a minute, or a date and time to finish by, and your sending hours (08:00 to 20:00 by default).',
      '**Check and start** shows the cost in SMS pages and when it will finish. Send yourself a **Test**, tick that everyone agreed to get texts, and press **Start sending**.',
      'Watch the progress: sent, delivered, failed and opted out, and what the agent did. Pause, resume or stop any time. **Not sent (CSV)** lists the numbers that didn’t get it.',
    ],
    tips: [
      'The agent slows down when texts start failing, pauses and tells you when most fail, and skips anyone who replied STOP or is on your do-not-contact list, even if they’re in your file.',
      'Out of SMS credits on {brand} SMS? The send waits instead of stopping, and carries on by itself once you buy credits in **Campaigns → Bulk SMS**.',
      'Characters like ₦, emoji or curly quotes make every text cost more (70 characters a page instead of 160). Improve with AI replaces them (₦ becomes N).',
      'Your plan counts the numbers in a send once, when it starts. Resuming a paused send doesn’t count them again.',
    ],
  },
  {
    slug: 'whatsapp-ads',
    category: 'grow',
    title: 'Get customers with WhatsApp ads (one click)',
    summary:
      'Facebook and Instagram ads that open a WhatsApp chat with you. The AI sets everything up with one button and your AI answers every chat.',
    minutes: 3,
    app: 'campaigns/whatsapp-ads',
    steps: [
      'Connect your WhatsApp number in **Channels** (the ad opens a chat with it).',
      'Open **Campaigns → WhatsApp ads**. Check the line that says the most the ad can spend. Press **Change** to set your own daily budget, number of days, or the product to promote.',
      'Press **Create my WhatsApp ad**. The first time, Facebook asks you to log in and allow ads.',
      'Watch the AI work: it picks what to promote, writes three versions, makes the picture, chooses who sees it (your city and 25 km around) and launches it.',
      'Facebook reviews the ad, usually within a few hours. You get a notification when it is live.',
      'Follow the results on the same page: WhatsApp chats, cost per chat, orders and sales from the ad. Pause, resume or stop at any time.',
    ],
    tips: [
      'WhatsApp ads are included on the **Growth** plan and higher (Growth runs 5 ads at once, Pro 20). On Free and Starter the page shows what you get and a button to see the Growth plan.',
      'You need a Facebook Page and a Facebook ad account with a working card. Link your WhatsApp number to your Page (Page settings → Linked accounts → WhatsApp).',
      'Facebook bills your own ad account directly. {brand} takes nothing from your ad money, and Facebook never spends more than the amount shown.',
      'Chats that start from an ad are free on WhatsApp for up to 7 days for people on the WhatsApp phone app, so your AI can follow up at no message cost.',
      'Versions that bring chats at a much higher cost are paused by themselves once about a third of the budget is spent.',
      'Add good product photos: the AI uses them in the ad. Without one, it makes a picture with Content Studio (one image credit).',
    ],
  },
  {
    slug: 'bulk-email',
    category: 'grow',
    title: 'Email many customers at once',
    summary:
      'Paste or import email addresses, or pick a tag, and send one email to everyone. Opens, clicks and bounces are tracked.',
    minutes: 3,
    app: 'campaigns/bulk-email',
    steps: [
      'Open **Campaigns → Bulk email**.',
      'Choose who gets it: paste email addresses (one a line, or “email, name”), import a CSV from Excel or Google Sheets, or pick a tag or all your contacts.',
      'Write a subject and the message. Write {{first_name}} to put in each person’s first name. Leave a blank line between paragraphs.',
      'Press **Check**: it shows how many people get it, lines that weren’t email addresses, people who unsubscribed or bounced before, and how many of this month’s campaign emails it uses.',
      'For pasted addresses, tick that these people agreed to get emails from you, then press **Send now**. The report is in **Campaigns → Broadcasts**.',
    ],
    tips: [
      'Every email has an unsubscribe link. Addresses that bounce or report spam are left out of your next emails automatically.',
      'If too many emails bounce (old or made-up addresses), the send pauses and tells you why. Clean the list, then press Resume.',
      'Set up your own email domain (**Email**) and campaigns come from your address instead of {brand}’s, which more people open.',
      'Importing contacts in **Contacts → Import**? Tick “Everyone in this file agreed to get marketing messages” so broadcasts can reach them.',
      'Opens are approximate: some mail apps open every email, others block the image that counts opens. Clicks are exact.',
    ],
  },
  {
    slug: 'reviews',
    category: 'grow',
    title: 'Get more Google reviews',
    summary: 'Automatically ask happy customers for a review after a purchase or visit.',
    minutes: 4,
    app: 'reviews/settings',
    steps: [
      'Open **Reviews → Settings** and paste your Google review link (search your business on Google, click **Ask for reviews**, copy the link).',
      'Choose when to ask: after an order is delivered, after a booking, or by hand.',
      'To ask past customers now, open **Reviews → Requests → Ask for reviews**. Type a customer’s name and phone or email and click **Add** (they’re saved to Contacts), or tick people from your contacts. Chat visitors who never left a phone or email can’t be asked, so they’re not listed.',
      'Customers get a friendly message with your link. New reviews and feedback appear in **Reviews**, and the AI can draft replies.',
      'Connect your **Google Business Profile** on the Reviews page to answer on Google from here: with **Reply automatically** on, good reviews are answered for you (checked every few hours) and the rest wait with a reply drafted. The Free plan includes 2 replies to Google reviews a month; paid plans have no limit.',
      'Reviews that were already on Google before you connected? The Google card shows how many have no reply: pick a rating (for example 4★ and 5★) and click **Answer now**. Answer 1–2★ reviews yourself with the drafted reply: Google doesn’t let anyone hide or remove honest reviews, but a calm reply helps; fake or abusive ones can be reported on Google (the three dots next to the review → **Report review**).',
    ],
  },
  {
    slug: 'content-studio',
    category: 'grow',
    title: 'Make posts and flyers with Content Studio',
    summary: 'Create social posts, captions and a month of content in minutes.',
    minutes: 5,
    app: 'content',
    steps: [
      'Open **Content Studio → Brand kit** and add your logo, colours, and the phone number and location you want on your flyers, once.',
      'Click **Create image** and describe what you want in a few words (“Weekend sale, 20% off shoes”). The AI turns it into a full professional design brief, so you don’t need a long description. Put exact words in quotes (“50% OFF”) to have them written in the picture.',
      'To use your own pictures, tap **Upload a photo** under *Your logo and photos*: add up to 4 product photos (or a picture whose style you like) and switch on **Put my logo in the design**. A logo you upload is recognised as a logo. The AI designs the flyer around them and takes its colours from your logo.',
      'Choose **Flyer**, **Ad creative** or **WhatsApp status** for a finished design with headline, services, call to action and your contact details, like the flyers professional designers make. Switch off **Put my contact details on it** if you don’t want them.',
      'Tap **Share** on any image: on a phone, **Status** posts the picture itself to your WhatsApp status, Instagram stories and more; or tap the WhatsApp, Facebook, X, LinkedIn, Telegram or Pinterest button to send a link with a preview.',
      'Image credits: a simple image uses 1 credit; a finished **Flyer**, **Ad creative** or **WhatsApp status** design uses 4, because it is made with the higher-quality model. Your plan’s credits refresh each month, and you can buy more under **Billing → Add-ons**.',
      'Use **Copy** to write captions in English, Nigerian Pidgin, Yoruba, Hausa, Igbo, French or Spanish.',
      'Use **Calendar** to plan a whole month of posts, then download them.',
    ],
  },
  {
    slug: 'growth-agent',
    category: 'grow',
    title: 'Find new customers with the Growth Agent',
    summary:
      'It finds businesses that show signs of needing you, explains why, and emails the right person politely.',
    minutes: 10,
    app: 'growth',
    steps: [
      'Set up **Business email** first (the agent sends from your own address).',
      'Open **Growth Agent → Setup**. Type who you want in your own words (e.g. “private schools in Abuja that may need school software; find the proprietor”) and click **Fill in settings**, or choose the kinds of businesses and cities yourself.',
      'Write or generate your offer. **What the agent understood** shows the problems you solve, who decides and which signs of need it looks for; click **Read my business again** after you change your products or knowledge base.',
      'Choose **Which leads get emails** (hot, warm, cold) and the days between reminders. Keep **Autopilot** off while you get comfortable: every email then waits for your approval.',
      'In **Prospects**, click **Why this lead?** to see the evidence the agent found on their public pages (with links), the person to contact, whether the email was checked and the score. Hot means they asked for it or show buying intent; a good contact alone is never hot.',
      'Want the emails in your own words? On the **Pro** plan and up, open **Your emails**, choose **Send my template as written** (or let the AI personalise it), and write the first email and any follow-ups. Words like {first_name}, {business} and {city} are filled in for each prospect. Click **Preview and approve** to see exactly what a real prospect would get, then **Approve and use**. The agent waits for your approval, and any edit needs a new one.',
      'Approve the first emails. Replies come to your inbox; interested people get follow-ups automatically. Mark deals as **Meeting**, **Negotiating**, **Lost** or **Customer** to keep the numbers right.',
      'The agent reads every reply: “no thanks” stops the follow-ups and marks the deal lost, “not now, try next month” waits until then, and “please write to our manager at …” starts a polite email to that person saying who suggested it.',
      'Each run searches past the businesses already on your list. When an area has nothing new for the kinds you chose, you’ll see **Searched to the end**: add more places or kinds of business. Only businesses worth writing to count toward your plan’s monthly prospects.',
      'The agent only reads public pages, respects robots.txt, never guesses email addresses and stops at the first unsubscribe.',
      'Phone numbers found on business websites are saved to **Contacts** (they are never cold-texted automatically). To text them yourself, open **Campaigns → Bulk SMS** and choose **From the Growth Agent**.',
      'Want individuals, not companies? Set **Who to find** to **Individuals only**. The agent then looks for self-employed people (tutors, photographers, tailors, artisans, health workers) and people asking for what you sell in public posts. Most people don’t publish an email in a post, so they wait on the **Buyer posts** tab for you to reply there; a phone number in the post is saved to **Contacts**.',
      'Selling home care or elder care? Tick the care kinds under **Kinds of businesses to find**: **Hospitals**, **Nursing, retirement & long-term care homes**, **Group homes**, **Rehab facilities** and **Adult day programs & day programs for seniors**. The agent searches each one separately (for example nursing homes, retirement homes and long-term care homes) so you get more of them.',
      'Not sure where to look? Under **Where to look**, type a country, state or region (or leave it empty for your own area) and click **Suggest places**. Tick the cities you want and click **Add to the list**, then **Save**. It also points out entries that look wrong, like a US state listed under Canada.',
      'Ran out of new businesses where you look? With **Add nearby places by itself** on (it is by default), the agent adds the nearest towns to **Where to look** and searches them, and tells you which ones it added. If you listed a whole country or state, it adds towns inside it. Remove any you don’t want, or turn the switch off.',
      'NGO or charity? (Business type **NGO & charity**.) Open the **Funding** tab: tick the causes you work on (we guess them from your website), add a sentence about what you do, and click **Find funding**. You get open grant calls from the web that fit your causes and country (with the deadline and amount when the call says them) and well-known funders to approach (foundations, UN agencies, the EU, embassies), each with how they usually fund. Mark each one **Preparing**, **Submitted**, **Won** or **Not successful**, keep notes, and click **Write a draft…** for a concept note, letter of inquiry or introduction email built from your own facts: fill in the [bracketed] parts with your real figures. We remind you 7 and 2 days before a deadline. We never apply for you, and you should always check the funder’s own page before applying.',
      'Want us to write to funders for you? Set up Business Email, then in **Write to funders** choose the address to send from, add your name and title, and turn it on (it’s off until you do). Click **Email this funder** on any opportunity: we find the email address the funder publishes on its own website (never a guessed one) and write a warm, personal email from what you told us about your work, without inventing stories or figures. By default each email waits for you to read, edit and send it; turn on **Send without asking me** to let them go by themselves (emails with [missing details] still wait). **Follow up when there’s no reply** sends a few short, kind notes (you choose how many and how many days apart); the last one thanks them and says you won’t write again. Any reply stops the follow-ups and we tell you. **Approach new funders by themselves** writes to your best matches, a few a day. Funders that only give by invitation are never emailed for you.',
      'Canada, Australia and New Zealand: the agent only writes to an address the business publishes on its own website (or its own email domain), about their work, as the law there allows. UK: companies on their own email domain only, never sole traders. Most EU countries need prior consent, so businesses there are skipped with the reason shown.',
    ],
  },
  {
    slug: 'business-email',
    category: 'grow',
    title: 'Get email at your own domain (info@yourbusiness.com)',
    summary: 'A guided wizard checks your domain’s DNS settings until everything is green.',
    minutes: 15,
    video: 'business-email',
    app: 'email/domains/new',
    steps: [
      'Open **Business Email** and click **Add your domain**. Type it (e.g. `mybusiness.com`).',
      'Choose an option: send and receive here, or keep your current mailbox (Google, Zoho, cPanel…) and connect it.',
      'We show a few **DNS records**. We detect where your domain is managed and show the exact steps for that company (GoDaddy, Namecheap, Hostinger, Cloudflare, Whogohost…).',
      'Add the records there (or click **Send to my web person**: they get a page with copy buttons).',
      'Come back and click **Check now**. Each record turns green when found; changes can take up to a few hours.',
      'Create addresses (info@, sales@, your name@) and start sending from **Business Email**.',
    ],
  },
  {
    slug: 'domains',
    category: 'grow',
    title: 'Buy a domain and hosting (yourbusiness.com)',
    summary: 'Search, pay by card or transfer, and connect business email in one click.',
    minutes: 5,
    app: 'domains',
    steps: [
      'Open **Domains & Hosting** and type your business name in the search box (e.g. `adafoods`).',
      'Pick an ending that is free (.com, .com.ng …) and click **Buy**. Choose how many years.',
      'Need a website? Tick a **hosting plan** in the same window. Already own a domain? Use **Buy hosting only**.',
      'Fill in the **owner details** (registries need the real owner) and pay by card or bank transfer.',
      'We register it in your name within minutes and notify you. Click **Connect business email** to add the email records for you.',
      'Leave **Auto-renew** on so your saved card renews it before it expires; otherwise we send you an invoice.',
    ],
  },
  {
    slug: 'website-health',
    category: 'grow',
    title: 'Keep your website healthy (SEO, uptime, security)',
    summary: 'Free checks that tell you in plain words what to fix.',
    minutes: 5,
    app: 'toolkit',
    steps: [
      'Open **Website Toolkit** and add your website.',
      'Click **Run SEO audit**. Each problem has a plain explanation and, often, an AI-written fix to copy.',
      'Turn on **Uptime monitor** to get an alert if your site goes down or your SSL certificate is about to expire.',
      'Run a **Security check** for missing protections your web person can add.',
    ],
  },
  {
    slug: 'analytics',
    category: 'grow',
    title: 'Understand your results (Analytics)',
    summary: 'Revenue, leads and bookings your AI front desk brought in, plus what customers ask.',
    minutes: 3,
    app: 'analytics',
    steps: [
      'Open **Analytics**. The top shows **revenue** for the period and how much came through chat.',
      'Below: conversations, how many the AI handled alone, new contacts and bookings, each compared with the previous period.',
      '**What customers ask about** groups questions into topics (prices, delivery, opening hours…). Use it to improve your website and offers.',
      '**Questions your assistant couldn’t answer**: click **Add answer** on each one so it knows next time.',
      'Click **Download** for a CSV (Excel) or a PDF report. Every Monday you also get a short summary by email.',
    ],
  },
  // ---------------- manage ----------------
  {
    slug: 'team',
    category: 'manage',
    title: 'Invite your team',
    summary: 'Give staff their own login with the right access.',
    minutes: 3,
    app: 'settings/team',
    steps: [
      'Open **Settings → Team** and click **Invite**.',
      'Enter their email and choose a role: **Admin** (everything except billing), **Agent** (inbox and contacts) or **Viewer** (read only).',
      'They get an email to join. You can change their role or remove them any time.',
    ],
  },
  {
    slug: 'billing',
    category: 'manage',
    title: 'Plans, billing and add-ons',
    summary: 'Upgrade, pay, download invoices and buy extra credits.',
    minutes: 3,
    app: 'billing',
    steps: [
      'Open **Billing** to see your plan, what you’ve used this month and your invoices.',
      'Click **Change plan** to upgrade or downgrade. You only pay the difference for the rest of the month.',
      'Need more AI replies, call minutes, phone lines or images? Buy an **add-on** without changing plan. Extra SMS are bought as **SMS credits** in **Campaigns → Bulk SMS**.',
      'The **Pricing** page always shows the current prices and what each plan includes. If you go over your plan’s call minutes, the extra minutes are added to your next invoice.',
      'Pay by card, transfer or USSD. Invoices and receipts download as PDF.',
      'Prefer bank transfer? Click **Transfer** on the invoice, pay into the account shown with the reference code, then tap **I’ve sent the money**. We confirm it and your plan updates.',
      'Before your plan renews we remind you 7, 3 and 1 days ahead by email, WhatsApp or SMS and in the dashboard. Click **Renew now** in the reminder to pay early: your new month still starts on the renewal date, so you lose no days.',
      'If a renewal isn’t paid on time, your paid features pause and the dashboard shows **Pay and renew**, **Upgrade or change plan** and **Continue on the Free plan** until you choose. Everything comes back as soon as it’s paid. After the grace period it moves to Free by itself.',
    ],
  },
  {
    slug: 'marketers',
    category: 'manage',
    title: 'Earn as a marketer',
    summary: 'Bring businesses to {brand} with your marketer ID and get paid when they subscribe.',
    minutes: 2,
    steps: [
      'Sign up at **Become a marketer** (under the sign-up form). You don’t need a business. Already have an account? Open your account menu → **Marketer dashboard** → **Get my marketer ID**.',
      'Your dashboard shows your **marketer ID** (like MK7Q2XH4) and a sign-up link. Give either to the businesses you talk to: they type the ID in the **Marketer ID** box when they sign up, or the link fills it in for them.',
      'Everyone who signs up with your ID appears under **People you brought in**, with whether they’ve subscribed yet.',
      'When one of them pays for a plan for the first time, you earn the amount for that plan (shown on your dashboard). Each person earns you money once.',
      'When your balance reaches the minimum withdrawal, click **Withdraw** and enter your bank account. We email you when the payout is in progress and when it’s paid.',
    ],
  },
  {
    slug: 'bank-transfers',
    category: 'sell',
    title: 'Take payments by bank transfer',
    summary: 'Let customers pay orders and deposits by transfer, and confirm them in one click.',
    minutes: 3,
    app: 'settings/payments',
    steps: [
      'Go to **Settings → Payments → Bank transfer**, switch on **Accept bank transfers** and add your account (bank, number, name).',
      'Optional: choose **Automatic confirmation** with Paystack (Pay with Transfer enabled) or Flutterwave. Each customer then gets a one-time account and the payment confirms itself.',
      'Customers pick **Bank transfer** at checkout, pay with the reference code and tap **I’ve sent the money**, with a receipt if they like.',
      'You’re alerted. Open **Orders & Products → Bank transfers**, check your bank app, then **Confirm** or **Not received**.',
      'We flag duplicate receipts and wrong amounts, but only your bank statement is proof: we never confirm a receipt by ourselves.',
    ],
  },
  {
    slug: 'quotes-invoices',
    category: 'sell',
    title: 'Send quotes and invoices customers sign and pay online',
    summary: 'Quote, get an e-signature, turn it into an invoice and get paid from one link.',
    minutes: 4,
    app: 'orders/documents',
    steps: [
      'Open **Orders & Products → Quotes & invoices** and click **New quote** (or **New invoice**).',
      'Add the customer (name plus email or phone), the items with prices and tax, a due date or “valid until” date, and your terms. Click **Save**.',
      'Click **Send**. The customer gets an email and, if they have chatted with you, a chat message with a link.',
      'On a quote, the customer reads it, signs with a finger or mouse, and clicks **Accept**. You’re notified. Click **Turn into invoice**, check it and send.',
      'On an invoice, the customer pays by card or bank transfer from the same link. Paid invoices update by themselves; record cash or POS payments with **Record payment**.',
      'Overdue invoices get a polite reminder every 3 days (up to 3 times). Turn this off, or set default terms, at the bottom of the list.',
    ],
    tips: [
      'If you change a signed document, the signature is cleared and the customer signs the new version.',
      'Every PDF shows the signer’s name, the time and a fingerprint of what they signed.',
    ],
  },
  {
    slug: 'website-builder',
    category: 'grow',
    title: 'Build a website or sales page',
    summary:
      'The assistant writes the page; buttons open WhatsApp, chat or your shop; forms become leads.',
    minutes: 5,
    app: 'sites',
    steps: [
      'Open **Website builder** and click **New page**. Choose the kind (business website, sales page, event, service) and say in a sentence what it is for.',
      'Click **Write it for me**. A first version appears with a headline, benefits, your products, questions and a contact form.',
      'Open any section to change the words, add photos, or pick what each button does (WhatsApp, chat, shop, booking, call). Add, remove or reorder sections with the arrows.',
      'Click **Save** to update the preview, then **Publish**. Copy the link for your bio, flyers, ads or status.',
      'Each form submission becomes a contact and a lead, and your speed-to-lead settings (instant text or call) apply. The page card shows views and leads.',
    ],
    tips: ['Leave the chat bubble on so your assistant answers visitors on the page.'],
  },
  {
    slug: 'automations',
    category: 'grow',
    title: 'Turn on ready-made automations',
    summary:
      'Thank-yous, reorder reminders, win-backs, rebooking and team tasks that run by themselves.',
    minutes: 3,
    app: 'automations',
    steps: [
      'Open **Automations**. Each card is one follow-up, grouped into selling more, bringing customers back and helping your team.',
      'Click **Set up** on a card to change the timing and the message. Tap a variable such as **First name** or **Shop link** to add it to the message.',
      'Switch the card on. From then on it runs by itself and the card shows how many messages went out.',
      'Messages go on the channel the customer last used (WhatsApp, SMS, Messenger, Instagram or email). WhatsApp needs an approved template once the 24-hour window has closed: pick one in the card.',
      'Before each message we check again: if the customer already ordered, booked or answered the quote, the message is skipped. Open **Recent** on the card to see what happened.',
    ],
    tips: [
      'Reorder reminders, win-backs and rebooking messages are marketing: they only go to customers who opted in, and never during quiet hours.',
      'Review requests, abandoned checkouts, booking and invoice reminders and missed-call text-back already have their own settings: the **Already built in** card links to them.',
    ],
  },
  {
    slug: 'developer-api',
    category: 'manage',
    title: 'Connect other apps (Zapier, Make, HubSpot, webhooks, API)',
    summary: 'Send leads and orders to your other tools, or let your developer use the API.',
    minutes: 5,
    app: 'integrations',
    steps: [
      '**No code:** open **Integrations → Webhooks**, paste a “Catch hook” address from Zapier or Make, and tick the events you want (new lead, order paid…).',
      '**Google Sheets:** click **Google Sheets → Connect** to add a row for every new lead.',
      '**HubSpot:** click **Connect HubSpot** and allow access. Contacts sync both ways every few minutes (matched by email, then phone).',
      '**Developer API:** in **Integrations → Developer API**, click **Create key**, choose what it may read or write, and copy the key (it’s shown once).',
      'Give the key and the API docs link (on the same page) to your developer. Revoke a key any time with one click.',
    ],
  },
  {
    slug: 'orders-on-your-website',
    category: 'manage',
    title: 'Show your chat orders and customers on your own website',
    summary:
      'One line, pasted where you’d add a chat widget, shows your orders and customers on your site.',
    minutes: 3,
    app: 'integrations',
    steps: [
      'Open **Integrations → Orders on your website**, choose an access code and click **Turn on**.',
      'Click **Copy** next to the line under **1. Copy this line**.',
      'Paste it where your website takes extra code, the same place you’d add a chat widget. WordPress: the free **WPCode** plugin → Header & Footer → Footer. Wix: Settings → Custom code. Shopify: theme.liquid, before `</body>`. Other builders: “Custom code”, “Header/footer scripts” or “Tracking code”.',
      'Pasted on an admin page (an address with /admin, /wp-admin or /dashboard)? The **Orders** button shows by itself. On other pages, add `#orders` to the end of the address (for example `yourwebsite.com/#orders`) or tick **Always show**. Type your access code once. The card in your dashboard says when it has been seen on your website.',
      'An **Orders** button now stays on your website in your browser only. It opens your orders (with airtime, data and token details and delivery status) and your customers, with search, filters and **Download (Excel)**.',
    ],
    tips: [
      'Visitors never see it: the button only shows in browsers where someone typed the access code.',
      'It adds its own Orders panel; it can’t change your website’s own users or transactions lists.',
      'Can’t add code to your website? Use **Open orders page** on the same card and bookmark it.',
      'Under **Security settings** you can allow only your website’s address, change the code, sign every browser out, or make a new line if the old one was shared.',
    ],
  },
  // ---------------- troubleshooting ----------------
  {
    slug: 'troubleshooting',
    category: 'help',
    title: 'Common problems and quick fixes',
    summary: 'The AI gave a wrong answer, WhatsApp is not replying, a payment didn’t show…',
    minutes: 5,
    app: 'help',
    steps: [
      '**Wrong answer:** open your assistant’s **Test your bot** tab, ask the same question, click **Correct this answer** and type the right one. Or add it on the **Q&A** tab. It’s learned at once.',
      '**WhatsApp not replying:** in **Channels**, check the number says **Connected**. If it shows an error, click **Reconnect**. Make sure the AI isn’t paused in that chat (Inbox → **Resume AI**).',
      '**Payment shows unpaid:** check the webhook URL is saved in your Paystack/Flutterwave/Stripe dashboard (Settings → Payments shows it). Then reopen the order: payments are re-checked every few minutes.',
      '**Chat bubble not on my site:** click **Check my site** in Channels. If you use a cache plugin (WP Rocket, LiteSpeed), clear the cache.',
      '**Emails go to spam:** open **Business Email → your domain** and make sure every record is green.',
      '**Still stuck?** Click **Help → Contact support** to open a ticket. Our AI assistant answers at once; press **Talk to a person** if you need someone from our team.',
    ],
  },
];

/** Replace {brand} everywhere in an article. */
export function brandArticle(a, brand) {
  const r = (s) => String(s).replaceAll('{brand}', brand);
  return {
    ...a,
    title: r(a.title),
    summary: r(a.summary),
    steps: a.steps.map(r),
    tips: (a.tips ?? []).map(r),
  };
}

/** Tiny markdown for steps: **bold** and `code`, everything else escaped. */
export function inlineHtml(s) {
  return String(s)
    .replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    )
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

export function searchArticles(list, q) {
  const words = String(q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  if (!words.length) return list;
  return list
    .map((a) => {
      const hay = `${a.title} ${a.summary} ${a.steps.join(' ')}`.toLowerCase();
      const score = words.reduce(
        (s, w) => s + (a.title.toLowerCase().includes(w) ? 3 : 0) + (hay.includes(w) ? 1 : 0),
        0,
      );
      return { a, score };
    })
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score)
    .map((x) => x.a);
}
