/**
 * Page tours: a short, spoken walkthrough of every dashboard page (components/layout/PageTour.jsx).
 *
 * Each tour is keyed by a route pattern relative to `/app/w/:ws/` (`:x` matches one segment, a
 * trailing `*` matches the rest). The most specific pattern wins. A step may point at something on
 * the page with `target`:
 *   - 'title' | 'actions' | 'tabs'   the page title, its header buttons, the section tabs
 *   - 'nav:<path>'                   the sidebar item for <path>
 *   - { text: 'New campaign' }       the first button, link or tab whose label starts with this
 * Missing targets are fine: the step is shown without a highlight. Keep each step to one or two
 * plain sentences: they are read aloud.
 */
export const TOURS = {
  '': {
    title: 'Home',
    steps: [
      {
        title: 'Welcome to your dashboard',
        text: 'Your AI assistant answers customers on your website, WhatsApp, SMS and phone, day and night. This short tour explains each page the first time you open it. You can skip it, replay it, or turn the voice off at any time.',
      },
      {
        title: 'Your day at a glance',
        text: 'Home shows today’s conversations, leads, orders and bookings, plus the next steps to finish your setup.',
        target: 'title',
      },
      {
        title: 'Everything lives in the menu',
        text: 'Use the menu on the left to move between your inbox, your AI assistant, channels, sales, bookings and more.',
        target: 'nav:inbox',
      },
      {
        title: 'Replay a tour any time',
        text: 'Click the compass button at the top of any page to hear its tour again. Help has step by step guides and videos.',
        target: '[data-tour="tour-button"]',
      },
    ],
  },

  'inbox*': {
    title: 'Inbox',
    steps: [
      {
        title: 'Every conversation in one place',
        text: 'Chats from your website, WhatsApp, SMS, Instagram, email and calls all arrive here in real time.',
      },
      {
        title: 'Filter what needs you',
        text: 'Use “Needs a person” to see chats where the AI asked for help, or “Assigned to me” for your own.',
        target: { text: 'Needs a person' },
      },
      {
        title: 'Take over from the AI',
        text: 'Open a chat and click Pause AI to answer yourself. Click Resume AI when you are done. Suggested replies help you answer faster.',
      },
    ],
  },

  bots: {
    title: 'Bots & Training',
    steps: [
      {
        title: 'Your AI assistants',
        text: 'Each bot is an assistant with its own knowledge and personality. Most businesses need just one.',
        target: 'title',
      },
      {
        title: 'Open a bot to teach it',
        text: 'Click a bot to add your website, documents, price lists and FAQs. The more it knows, the better it answers.',
        target: 'actions',
      },
    ],
  },
  'bots/:id': {
    title: 'Knowledge',
    steps: [
      {
        title: 'What your assistant knows',
        text: 'Add your website address, upload documents or paste text. Everything here is what the AI uses to answer.',
      },
      {
        title: 'More ways to train it',
        text: 'Use the tabs for questions and answers, the playground to test it, the questions it couldn’t answer, and its settings.',
        target: 'tabs',
      },
    ],
  },
  'bots/:id/qa': {
    title: 'Questions & answers',
    steps: [
      {
        title: 'Exact answers to common questions',
        text: 'Add a question and the exact answer you want. The AI uses these first, so they are perfect for prices, policies and opening hours.',
      },
    ],
  },
  'bots/:id/playground': {
    title: 'Playground',
    steps: [
      {
        title: 'Test before customers do',
        text: 'Ask your assistant anything here. You will see its answer and the sources it used, so you can fix anything it gets wrong.',
      },
    ],
  },
  'bots/:id/unanswered': {
    title: 'Unanswered questions',
    steps: [
      {
        title: 'What customers asked that it didn’t know',
        text: 'Check this list every week. Type the right answer once and your assistant learns it straight away.',
      },
    ],
  },
  'bots/:id/actions': {
    title: 'Actions',
    steps: [
      {
        title: 'Let your assistant check your systems',
        text: 'Connect your own website or app (an order tracker, stock list or booking system). When a customer asks “where is my order?”, the assistant looks it up and answers with the real status.',
      },
      {
        title: 'Test first',
        text: 'Use Test to see exactly what your system sends back. Every call is listed, so you can see what the assistant checked.',
      },
    ],
  },
  'bots/:id/settings': {
    title: 'Bot settings',
    steps: [
      {
        title: 'Personality and rules',
        text: 'Set the name, tone, language and what the assistant should never talk about. You also choose when it hands a chat to a person.',
      },
    ],
  },

  channels: {
    title: 'Channels',
    steps: [
      {
        title: 'Where customers reach you',
        text: 'Connect the places your customers already use: your website chat bubble, WhatsApp, SMS, Instagram, Facebook and Telegram.',
        target: 'title',
      },
      {
        title: 'Start with your website',
        text: 'Customise the chat bubble and install it with one copy and paste, or with the WordPress plugin. You also get a chat link and QR code to share.',
      },
      {
        title: 'Then WhatsApp',
        text: 'Click connect on WhatsApp and follow the steps. Once connected, your assistant replies to WhatsApp messages automatically.',
      },
    ],
  },
  'channels/web/:id': {
    title: 'Website chat',
    steps: [
      {
        title: 'Make the chat bubble yours',
        text: 'Change the colour, greeting, position and quick questions. The preview on the right updates as you go.',
      },
      {
        title: 'Install it',
        text: 'Copy the code onto your website, or send the instructions to whoever manages it. Check my site confirms it is working.',
      },
    ],
  },
  'channels/forms': {
    title: 'Chat forms',
    steps: [
      {
        title: 'Forms inside the chat',
        text: 'Collect quotes, bookings or feedback without sending customers to another site. On WhatsApp the form opens inside WhatsApp; elsewhere it is a short link.',
        target: 'title',
      },
      {
        title: 'Sent at the right moment',
        text: 'Add keywords like “quote” and the form goes out when a customer mentions them. You can also send any form from the inbox.',
        target: 'actions',
      },
      {
        title: 'Answers land in your CRM',
        text: 'Names, emails and phone numbers fill in the contact, the answers appear in the chat, and you get notified.',
      },
    ],
  },
  'channels/m/:id': {
    title: 'Channel details',
    steps: [
      {
        title: 'One connected channel',
        text: 'See its status, send a test message, manage message templates and disconnect it if you need to.',
      },
    ],
  },

  contacts: {
    title: 'Contacts & Leads',
    steps: [
      {
        title: 'Your customer list builds itself',
        text: 'Everyone who chats, calls, orders or books is added here automatically, with their full history.',
        target: 'title',
      },
      {
        title: 'Pipeline and tasks',
        text: 'Use the tabs to move leads through your sales stages and keep track of follow-up tasks and reminders.',
        target: 'tabs',
      },
      {
        title: 'Import, export and filter',
        text: 'Import a spreadsheet of existing customers, filter by tag or score, and export a list for a campaign.',
        target: 'actions',
      },
    ],
  },
  'contacts/:id': {
    title: 'Contact',
    steps: [
      {
        title: 'Everything about one customer',
        text: 'See every message, order, booking and call in one timeline. Add notes, tags and tasks, and check their marketing consent.',
      },
    ],
  },
  'contacts/duplicates': {
    title: 'Duplicates',
    steps: [
      {
        title: 'Merge the same person',
        text: 'When someone contacts you on two channels they may appear twice. Merge them to keep one clean record.',
      },
    ],
  },
  pipeline: {
    title: 'Pipeline',
    steps: [
      {
        title: 'Your sales stages',
        text: 'Drag each lead from stage to stage as the deal moves forward. The total value of each stage is shown at the top.',
      },
    ],
  },
  tasks: {
    title: 'Tasks',
    steps: [
      {
        title: 'Never forget a follow-up',
        text: 'Tasks remind you to call back, send a quote or check in. You get a reminder when each one is due.',
      },
    ],
  },

  orders: {
    title: 'Orders',
    steps: [
      {
        title: 'Every order in one list',
        text: 'Orders placed in chat or in your online shop appear here. Unpaid ones are followed up automatically.',
        target: 'title',
      },
      {
        title: 'Products, coupons and more',
        text: 'Use the tabs to manage products, coupons, bank transfers and your shop settings.',
        target: 'tabs',
      },
      {
        title: 'Open an order',
        text: 'Click an order to mark it as preparing or delivered. The customer is updated automatically at each step.',
      },
    ],
  },
  'orders/products': {
    title: 'Products',
    steps: [
      {
        title: 'What you sell',
        text: 'Add products with photos, prices, options and stock. Your assistant uses this list to answer questions and take orders.',
        target: 'actions',
      },
      {
        title: 'Faster ways to add them',
        text: 'Import from a spreadsheet or your website, or add airtime, data and electricity tokens in a few clicks.',
      },
      {
        title: 'Your online store',
        text: 'Click “Set up my store with AI” to put your products on your own store page with your name and logo. New products wait for “Sync”, or go on automatically.',
      },
    ],
  },
  'orders/products/:id': {
    title: 'Product',
    steps: [
      {
        title: 'Edit a product',
        text: 'Set the name, price, photos, options like size or colour, and stock. Click save when you are done.',
      },
    ],
  },
  'orders/coupons': {
    title: 'Coupons',
    steps: [
      {
        title: 'Discount codes',
        text: 'Create a code for a percentage or fixed amount off, with an end date and a usage limit. Customers type it at checkout.',
      },
    ],
  },
  'orders/kitchen': {
    title: 'Kitchen screen',
    steps: [
      {
        title: 'Orders to cook',
        text: 'Paid and pay-on-delivery orders appear here as tickets, oldest first, with the table number or Delivery/Pickup. A new order rings.',
      },
      {
        title: 'One tap per step',
        text: 'Tap Start cooking, then Ready (or Out for delivery), then Done. The customer gets a message at each step, with the ready time you set.',
        target: 'actions',
      },
      {
        title: 'Printing tickets',
        text: 'Tap the printer button on a ticket to print it. Switch on “Print new orders here” to print every new order on the printer connected to this computer or tablet. Internet printers added in Delivery & shop print by themselves.',
      },
      {
        title: 'Kitchen hours and tables',
        text: 'Set your kitchen hours, cooking time, table QR codes and kitchen printers in Delivery & shop.',
        target: 'tabs',
      },
    ],
  },
  'orders/transfers': {
    title: 'Bank transfers',
    steps: [
      {
        title: 'Confirm transfers here',
        text: 'When a customer says they have paid by bank transfer, it appears here with their receipt and our checks.',
      },
      {
        title: 'Always check your bank app first',
        text: 'Click Confirm only when you see the money in your account. Click Not received if it hasn’t arrived, and the customer is told.',
      },
    ],
  },
  'orders/settings': {
    title: 'Shop settings',
    steps: [
      {
        title: 'How you sell',
        text: 'Set delivery areas and fees, pickup, pay on delivery, tax and your online shop page.',
      },
    ],
  },
  automations: {
    title: 'Automations',
    steps: [
      {
        title: 'Ready-made follow-ups',
        text: 'Each card is one automation. Switch it on and it runs by itself: thank-you messages, reorder reminders, win-backs and more.',
        target: 'title',
      },
      {
        title: 'Set up',
        text: 'Open a card to change the timing and the message. Marketing messages only go to customers who opted in, and never during quiet hours.',
      },
      {
        title: 'Already built in',
        text: 'Review requests, abandoned checkouts, booking and invoice reminders and missed-call text-back are set up on their own pages. The links at the bottom take you there.',
      },
    ],
  },
  sites: {
    title: 'Website builder',
    steps: [
      {
        title: 'Pages that sell',
        text: 'Create a website, a sales page for one offer, or an event page. The assistant writes the first version from your business details.',
        target: 'actions',
      },
      {
        title: 'Views and leads',
        text: 'Each card shows how many people opened the page and how many filled in its form. Leads also appear in Contacts.',
      },
    ],
  },
  'sites/:id': {
    title: 'Page editor',
    steps: [
      {
        title: 'Edit the sections',
        text: 'Open a section to change its words, photos and buttons. Use the arrows to reorder, and Add a section for more.',
      },
      {
        title: 'Buttons that work',
        text: 'Buttons open WhatsApp, your chat, shop or bookings, so visitors reach you in one tap.',
      },
      {
        title: 'Save, then publish',
        text: 'The preview updates when you save. Click Publish to make the page live and copy its link.',
        target: 'actions',
      },
    ],
  },
  'orders/documents': {
    title: 'Quotes & invoices',
    steps: [
      {
        title: 'Quotes and invoices',
        text: 'Send a quote the customer can sign online, turn it into an invoice, and get paid by card or bank transfer from the same link.',
        target: 'actions',
      },
      {
        title: 'What is owed',
        text: 'The boxes show what customers still owe you, what is overdue and what has been paid. Overdue invoices get gentle reminders automatically.',
      },
    ],
  },
  'orders/documents/:id': {
    title: 'Quote or invoice',
    steps: [
      {
        title: 'Edit, then send',
        text: 'Add the items and the customer, then click Send. They get an email and a chat message with a link to view, sign and pay.',
        target: 'actions',
      },
      {
        title: 'Signatures',
        text: 'When the customer signs, you see their name, the time and the signature. If you edit a signed document, it needs signing again.',
      },
    ],
  },
  'orders/:id': {
    title: 'Order',
    steps: [
      {
        title: 'One order',
        text: 'See what was bought, the payment and delivery details. Move the order forward with the status buttons; the customer gets each update.',
      },
      {
        title: 'Get paid',
        text: 'If it is unpaid, copy the payment link or bank transfer link and send it to the customer.',
      },
    ],
  },

  bookings: {
    title: 'Bookings',
    steps: [
      {
        title: 'Your appointments',
        text: 'Bookings made in chat, by phone or on your booking page appear in this calendar.',
        target: 'title',
      },
      {
        title: 'Services, team and settings',
        text: 'Use the tabs to add the services you offer, your team’s working hours, deposits and reminders.',
        target: 'tabs',
      },
    ],
  },
  'bookings/services': {
    title: 'Services',
    steps: [
      {
        title: 'What customers can book',
        text: 'Tap “Fill in for me” and your assistant drafts your services and opening hours from your business info, for you to adjust. Or add each service with its length, price and an optional deposit.',
      },
    ],
  },
  'bookings/team': {
    title: 'Team',
    steps: [
      {
        title: 'Who works when',
        text: 'Tap “Fill in for me” to draft each person’s hours and services from your business info, or set them yourself. Add days off, and connect Google Calendar to avoid double bookings.',
      },
    ],
  },
  'bookings/settings': {
    title: 'Booking settings',
    steps: [
      {
        title: 'Your booking rules',
        text: 'Choose how far ahead people can book, the cancellation window, reminders and your public booking page.',
      },
    ],
  },
  'bookings/:id': {
    title: 'Booking',
    steps: [
      {
        title: 'One appointment',
        text: 'See the customer, service and deposit. Reschedule, cancel, or mark it completed or a no-show.',
      },
    ],
  },

  receptionist: {
    title: 'AI Receptionist',
    steps: [
      {
        title: 'Your AI answers the phone',
        text: 'Every call it takes is listed here with a summary, a recording and what the caller wanted.',
        target: 'title',
      },
      {
        title: 'Set it up',
        text: 'Use the tabs to get a phone line, test a call, see leads and change what the receptionist says.',
        target: 'tabs',
      },
    ],
  },
  'receptionist/numbers': {
    title: 'Phone line',
    steps: [
      {
        title: 'Get your AI phone line',
        text: 'Get a new number in one click, or forward your existing line to it. Calls are answered day and night.',
      },
      {
        target: 'ai-phone',
        title: 'Phone calling with AI',
        text: 'Turn on a natural-sounding AI voice: use our number, or connect your own provider (6X, FlyNumber, CloudyVoice or any SIP line). You see every price and approve before anything is set up or charged.',
      },
    ],
  },
  'receptionist/test': {
    title: 'Test call',
    steps: [
      {
        title: 'Try it yourself',
        text: 'Talk to your receptionist in the browser to hear exactly what callers hear. Test calls are not counted.',
      },
    ],
  },
  'receptionist/leads': {
    title: 'Leads',
    steps: [
      {
        title: 'Call new leads in seconds',
        text: 'Connect your website form or Facebook lead ads. New leads are called or texted straight away, while they are still interested.',
      },
    ],
  },
  'receptionist/insights': {
    title: 'Call insights',
    steps: [
      {
        title: 'What callers want',
        text: 'See call volumes, missed calls, bookings made by phone and the most common reasons people call.',
      },
    ],
  },
  'receptionist/settings': {
    title: 'Receptionist settings',
    steps: [
      {
        title: 'What it says and does',
        text: 'Set the greeting, voice, opening hours, when to transfer to you, and text-back for missed calls.',
      },
    ],
  },
  'receptionist/calls/:id': {
    title: 'Call',
    steps: [
      {
        title: 'One call',
        text: 'Listen to the recording, read the transcript and summary, and follow up with the caller.',
      },
    ],
  },

  campaigns: {
    title: 'Campaigns',
    steps: [
      {
        title: 'Message many customers at once',
        text: 'Send WhatsApp, SMS or email campaigns to customers who agreed to hear from you, and see the sales they bring in.',
        target: 'title',
      },
      {
        title: 'Create one',
        text: 'Click New campaign, pick who gets it, write the message and send now or schedule it.',
        target: 'actions',
      },
      {
        title: 'Automatic follow-ups',
        text: 'Drips send a series of messages automatically, for example after a first order.',
        target: 'tabs',
      },
    ],
  },
  'campaigns/new': {
    title: 'New campaign',
    steps: [
      {
        title: 'Four quick steps',
        text: 'Choose the channel and audience, write the message with personal details like first name, check the preview and cost, then send or schedule.',
      },
    ],
  },
  'campaigns/:id/edit': {
    title: 'Edit campaign',
    steps: [
      {
        title: 'Change before it sends',
        text: 'Update the audience, message or schedule. Campaigns that have started sending can’t be changed.',
      },
    ],
  },
  'campaigns/bulk-sms': {
    title: 'Bulk SMS',
    steps: [
      {
        title: 'Text many people at once',
        text: 'Paste or import numbers, or pick a tag, write the message, press Check to see the count, then Send.',
      },
      {
        title: 'SMS credits',
        text: 'Your plan’s SMS are used first each month. Buy credits to send more: they never expire.',
      },
    ],
  },
  'campaigns/whatsapp-ads': {
    title: 'WhatsApp ads',
    steps: [
      {
        title: 'One button does it all',
        text: 'Press Create my WhatsApp ad: the AI picks what to promote, writes three versions, makes the picture, chooses who sees it and launches it on Facebook and Instagram.',
      },
      {
        title: 'You see the most it can spend',
        text: 'The budget is shown before you press the button and Facebook never spends more. Facebook bills your own ad account; we take nothing.',
      },
      {
        title: 'Chats, orders and sales',
        text: 'Every chat from the ad is answered by your AI. Here you see chats, cost per chat, orders and sales from the ad. Weak versions are paused by themselves.',
      },
    ],
  },
  'campaigns/bulk-email': {
    title: 'Bulk email',
    steps: [
      {
        title: 'Email many people at once',
        text: 'Paste or import email addresses, or pick a tag, write a subject and message, press Check to see who gets it, then Send.',
      },
      {
        title: 'Only people who agreed',
        text: 'Every email has an unsubscribe link. Addresses that bounce or report spam are left out next time, and a campaign with too many bounces pauses by itself.',
      },
      {
        title: 'Your monthly allowance',
        text: 'Your plan includes a number of campaign emails each month. With your own email domain set up, emails come from your address.',
      },
    ],
  },
  'campaigns/sms-agent': {
    title: 'SMS agent',
    steps: [
      {
        title: 'Very large sends, spread out',
        text: 'One message to thousands or millions of numbers. The agent sends a batch every minute during your sending hours and keeps count of every number.',
      },
      {
        title: 'It watches the send for you',
        text: 'It slows down when texts fail, pauses and tells you when most fail, skips anyone who replied STOP, and waits for credits instead of stopping.',
      },
      {
        title: 'Yearly Growth and Pro',
        text: 'The SMS agent comes with the yearly Growth and Pro plans.',
      },
    ],
  },
  'campaigns/sms-agent/:blastId': {
    title: 'One SMS send',
    steps: [
      {
        title: 'Write, then improve',
        text: 'Write the message and press Improve with AI for shorter, clearer versions that cost one page.',
      },
      {
        title: 'Add the numbers',
        text: 'Upload a CSV or text file (phone, name), paste numbers, or add your contacts who agreed to texts.',
      },
      {
        title: 'Check, test, start',
        text: 'Check shows the cost and finish time. Send yourself a test, then start. You can pause or stop any time.',
      },
    ],
  },
  'campaigns/drips': {
    title: 'Drips',
    steps: [
      {
        title: 'Messages that send themselves',
        text: 'Set a trigger, like a new contact or a first order, then the messages and the wait between them.',
      },
    ],
  },
  'campaigns/:id': {
    title: 'Campaign report',
    steps: [
      {
        title: 'How it did',
        text: 'See how many were delivered, read and clicked, the replies, and the revenue the campaign brought in.',
      },
    ],
  },

  reviews: {
    title: 'Reviews',
    steps: [
      {
        title: 'More good reviews',
        text: 'Customers are asked for a review automatically after an order or appointment. New reviews appear here.',
        target: 'title',
      },
      {
        title: 'Reply in one click',
        text: 'The AI drafts a polite reply to each review. Edit it if you like, then post it.',
      },
      {
        title: 'Requests and settings',
        text: 'Use the tabs to see who was asked and to choose when and where requests are sent.',
        target: 'tabs',
      },
    ],
  },
  'reviews/products': {
    title: 'Product reviews',
    steps: [
      {
        title: 'Reviews from real buyers',
        text: 'Once a customer pays, their order page asks them to rate each product. Only buyers can review, so every review is genuine.',
        target: 'title',
      },
      {
        title: 'Reply, hide or approve',
        text: 'Thank people with a reply that shows on the product page. Hide a review that breaks your rules, or switch on checking before reviews go live.',
      },
    ],
  },
  'reviews/requests': {
    title: 'Review requests',
    steps: [
      {
        title: 'Who was asked',
        text: 'Every review request with its status. You can also send one by hand.',
      },
    ],
  },
  'reviews/settings': {
    title: 'Review settings',
    steps: [
      {
        title: 'When to ask',
        text: 'Choose how long after an order or booking to ask, the channel, and the review sites to send people to.',
      },
    ],
  },

  content: {
    title: 'Content Studio',
    steps: [
      {
        title: 'Posts and images for social media',
        text: 'Describe what you want and get an on-brand image with your logo and text, ready to post.',
        target: 'title',
      },
      {
        title: 'More tools',
        text: 'Use the tabs for captions and ad copy, a month of post ideas, your gallery, brand kit and link in bio page.',
        target: 'tabs',
      },
    ],
  },
  'content/copy': {
    title: 'Copy',
    steps: [
      {
        title: 'Captions and ad text',
        text: 'Pick the kind of text and the language, describe your offer, and get several versions to choose from.',
      },
    ],
  },
  'content/social': {
    title: 'Facebook & Instagram',
    steps: [
      {
        title: 'Post without leaving',
        text: 'Connect your Facebook Page once. Pick an image you made, write a caption and post to Facebook and Instagram now or at a set time.',
        target: 'title',
      },
      {
        title: 'Comments answered for you',
        text: 'Choose how your AI answers comments: a public reply, a private message, or both. Every reply shows under Comment replies.',
      },
      {
        title: 'Comment to DM',
        text: 'Ask people to comment a word like PRICE. A rule sends each of them a private message with your price list or shop link, and the chat continues in your inbox.',
      },
    ],
  },
  'content/calendar': {
    title: 'Content calendar',
    steps: [
      {
        title: 'A month of ideas',
        text: 'Generate a posting plan for the month with holidays and themes, then export it to your calendar.',
      },
    ],
  },
  'content/gallery': {
    title: 'Gallery',
    steps: [
      {
        title: 'Everything you made',
        text: 'All your images in one place. Download them or use them again.',
      },
    ],
  },
  'content/brand': {
    title: 'Brand kit',
    steps: [
      {
        title: 'Your look',
        text: 'Upload your logo and choose your colours and fonts. Every image uses them automatically.',
      },
    ],
  },
  'content/bio': {
    title: 'Link in bio',
    steps: [
      {
        title: 'One link for your profile',
        text: 'Build a simple page with your shop, booking, WhatsApp and social links, then put its link in your Instagram or TikTok bio.',
      },
    ],
  },

  growth: {
    title: 'Growth Agent',
    steps: [
      {
        title: 'An AI that finds you customers',
        text: 'Tell it who you sell to and where. It finds matching businesses, writes to them and follows up.',
        target: 'title',
      },
      {
        title: 'You stay in control',
        text: 'Check the prospects it found and approve messages before they are sent, or let it run on autopilot.',
        target: 'tabs',
      },
      {
        title: 'Your own emails (Pro)',
        text: 'On Pro and up, write the emails yourself under "Your emails", preview them on a real prospect and approve them before the agent uses them.',
        target: 'tabs',
      },
    ],
  },

  'email*': {
    title: 'Business Email',
    steps: [
      {
        title: 'Email with your own name',
        text: 'Send and receive as info at your business, right here. Your assistant can answer common emails for you.',
        target: 'title',
      },
      {
        title: 'Set up your domain',
        text: 'The setup guide shows the exact settings to add where you bought your domain, and checks them for you.',
      },
    ],
  },
  'email/domains*': {
    title: 'Email domains',
    steps: [
      {
        title: 'Connect your domain',
        text: 'Follow the steps to add your domain’s email records. Each one turns green when it is correct.',
      },
    ],
  },
  'email/settings': {
    title: 'Email settings',
    steps: [
      {
        title: 'Addresses and replies',
        text: 'Create addresses for your team, set signatures and auto-replies, and choose what the AI answers.',
      },
    ],
  },

  toolkit: {
    title: 'Website Toolkit',
    steps: [
      {
        title: 'Keep your website healthy',
        text: 'Check your website’s Google ranking problems and security, and get told the moment it goes down.',
        target: 'title',
      },
      {
        title: 'Add your site',
        text: 'Add your website address to run your first check. Fixes are written in plain language, and the AI can draft them.',
        target: 'actions',
      },
      {
        title: 'Monitors and status pages',
        text: 'Use the tabs for uptime monitors, incidents and a public status page.',
        target: 'tabs',
      },
    ],
  },
  'toolkit/sites/:id*': {
    title: 'Website report',
    steps: [
      {
        title: 'Your site’s report',
        text: 'See the score, the problems found and how to fix each one. Run a new check after you make changes.',
      },
    ],
  },
  'toolkit/monitors*': {
    title: 'Monitors',
    steps: [
      {
        title: 'Know when your site is down',
        text: 'We check your website every few minutes and alert you by email, SMS or WhatsApp if it stops working.',
      },
    ],
  },
  'toolkit/incidents': {
    title: 'Incidents',
    steps: [
      {
        title: 'Outage history',
        text: 'Every time a monitor went down, how long it lasted and when it came back.',
      },
    ],
  },
  'toolkit/visibility': {
    title: 'AI search visibility',
    steps: [
      {
        title: 'Does AI recommend you?',
        text: 'We ask an AI assistant the questions your customers ask, like “best salon in Ikeja”, and show who it names.',
      },
      {
        title: 'Get named',
        text: 'Follow the fixes in order: complete your Google profile, collect reviews and say clearly what you do and where.',
      },
    ],
  },
  'toolkit/status-pages': {
    title: 'Status pages',
    steps: [
      {
        title: 'A public status page',
        text: 'Share a page that shows customers whether your services are working.',
      },
    ],
  },

  analytics: {
    title: 'Analytics',
    steps: [
      {
        title: 'What your assistant earns you',
        text: 'Revenue comes first, then conversations, leads, bookings and the questions customers ask most.',
        target: 'title',
      },
      {
        title: 'Reports',
        text: 'Change the date range, download a PDF or spreadsheet, and get a summary by email every Monday.',
        target: 'actions',
      },
    ],
  },
  domains: {
    title: 'Domains & Hosting',
    steps: [
      {
        title: 'Your website address',
        text: 'Buy a domain and hosting for your business without leaving the dashboard. If it says coming soon, join the waiting list.',
        target: 'title',
      },
      {
        title: 'Search and buy',
        text: 'Type your business name, pick an ending that is free, add hosting if you need a website, then pay by card or bank transfer.',
      },
      {
        title: 'Connect your email',
        text: 'Once your domain is active, press Connect business email and we add the email records for you. Turn on auto-renew so you never lose it.',
      },
    ],
  },
  integrations: {
    title: 'Integrations',
    steps: [
      {
        title: 'Connect your other tools',
        text: 'Send new leads and orders to Google Sheets, HubSpot, Zapier, Make or your own system with webhooks.',
        target: 'title',
      },
      {
        title: 'Orders on your website',
        text: 'Add one line to your own website, where you would add a chat script, to see your chat orders and customers there behind an access code.',
      },
      {
        title: 'For developers',
        text: 'Create an API key here if a developer is building something for you.',
      },
    ],
  },

  'settings/workspace': {
    title: 'Business profile',
    steps: [
      {
        title: 'Your business details',
        text: 'Your business name, logo, time zone, currency and contact details. These appear on receipts and messages.',
      },
      {
        title: 'All settings',
        text: 'Use the tabs to manage your team, security, AI keys, notifications and payments.',
        target: 'tabs',
      },
    ],
  },
  'settings/team': {
    title: 'Team',
    steps: [
      {
        title: 'Invite your team',
        text: 'Add people by email and choose a role: admin, agent for the inbox and contacts, or viewer.',
      },
    ],
  },
  'settings/profile': {
    title: 'My profile',
    steps: [{ title: 'About you', text: 'Your name, photo, email and the language you prefer.' }],
  },
  'settings/security': {
    title: 'Security',
    steps: [
      {
        title: 'Protect your account',
        text: 'Change your password and turn on two-step sign in with an authenticator app. You can also sign out other devices.',
      },
    ],
  },
  'settings/ai': {
    title: 'AI keys & usage',
    steps: [
      {
        title: 'How many AI messages you use',
        text: 'See this month’s usage. You can also add your own OpenAI or Anthropic key if you prefer to pay them directly.',
      },
    ],
  },
  'settings/inbox': {
    title: 'Inbox settings',
    steps: [
      {
        title: 'How chats are shared',
        text: 'Choose who gets new chats, when they close automatically, and save replies you type often.',
      },
    ],
  },
  'settings/crm': {
    title: 'Contacts settings',
    steps: [
      {
        title: 'Your sales stages and fields',
        text: 'Rename the pipeline stages, add custom fields and set how leads are scored.',
      },
    ],
  },
  'settings/notifications': {
    title: 'Notifications',
    steps: [
      {
        title: 'How we alert you',
        text: 'Choose which alerts you get by email, in the app and as push notifications on your phone.',
      },
      {
        title: 'Phone calls for payments',
        text: 'Turn on calls if you want your phone to ring when a customer pays.',
      },
    ],
  },
  'settings/payments': {
    title: 'Payments',
    steps: [
      {
        title: 'Get paid directly',
        text: 'Connect your own Paystack, Flutterwave or Stripe account. Money goes straight to you.',
      },
      {
        title: 'Bank transfers and alerts',
        text: 'Turn on bank transfers with your account details, and choose how you are alerted when someone pays.',
      },
    ],
  },

  billing: {
    title: 'Billing',
    steps: [
      {
        title: 'Your plan and usage',
        text: 'See your plan, what you used this month and your invoices. Pay by card or bank transfer.',
        target: 'title',
      },
      {
        title: 'Change plan or buy extras',
        text: 'Use the tabs to compare plans, earn from referrals, or manage clients as an agency.',
        target: 'tabs',
      },
    ],
  },
  'billing/plans': {
    title: 'Plans',
    steps: [
      {
        title: 'Compare plans',
        text: 'Pick a plan that fits. When you upgrade you only pay the difference for the rest of the month.',
      },
    ],
  },
  'billing/referrals': {
    title: 'Referrals',
    steps: [
      {
        title: 'Earn by sharing',
        text: 'Share your link. When someone you refer pays, you earn a commission.',
      },
    ],
  },
  'billing/agency': {
    title: 'Agency',
    steps: [
      {
        title: 'Run it for your clients',
        text: 'Create workspaces for your clients, copy your setup to them, and use your own brand and domain.',
      },
    ],
  },
  help: {
    title: 'Help',
    steps: [
      {
        title: 'Help is here',
        text: 'Step by step guides in plain language, short videos, and a support form when you need a person.',
        target: 'title',
      },
      {
        title: 'Take the full tour again',
        text: 'Click Take the tour to replay the welcome tour from your home page.',
        target: 'actions',
      },
    ],
  },
};

function score(pattern, segs) {
  const wild = pattern.endsWith('*');
  const p = (wild ? pattern.slice(0, -1) : pattern).split('/').filter(Boolean);
  if (wild ? segs.length < p.length : segs.length !== p.length) return -1;
  let s = 0;
  for (let i = 0; i < p.length; i += 1) {
    if (p[i].startsWith(':')) s += 1;
    else if (p[i] === segs[i]) s += 10;
    else return -1;
  }
  return s * 2 + (wild ? 0 : 1);
}

/** The tour key for a path inside the workspace (e.g. `orders/products`), or null. */
export function tourKeyFor(subpath) {
  const segs = String(subpath || '')
    .split('/')
    .filter(Boolean);
  let best = null;
  let bestScore = -1;
  for (const key of Object.keys(TOURS)) {
    const s = score(key, segs);
    if (s > bestScore) {
      best = key;
      bestScore = s;
    }
  }
  return best;
}
