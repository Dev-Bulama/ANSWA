/**
 * Knowledge-base content for the six fictional demo businesses.
 * Websites are fictional; prices are realistic for late 2026.
 */

const naira = (n) => `₦${n.toLocaleString('en-NG')}`;
const dollars = (n) => `$${n.toLocaleString('en-US')}`;

export const KB = {
  'iya-bisis-kitchen': {
    bot: {
      name: 'Iya Bisi Assistant',
      greeting: 'Hello! 👋 Welcome to Iya Bisi’s Kitchen. Wetin you go like chop today?',
      tone: 'friendly',
      instructions:
        'Reply in Nigerian Pidgin when the customer writes in Pidgin. Always mention the delivery fee for their area when they order.',
    },
    site: 'https://iyabisiskitchen.ng',
    pages: [
      {
        path: '/',
        title: "Iya Bisi's Kitchen | Home-style Nigerian food in Surulere",
        text: `## Welcome to Iya Bisi's Kitchen
Home-style Nigerian food cooked fresh every morning in Surulere, Lagos, since 2009. Iya Bisi started with one pot of ofada stew at Bode Thomas Street; today we feed offices, families and parties across Lagos.

## Why customers love us
- Everything is cooked fresh daily, no reheated food.
- Generous portions at fair prices.
- Order on WhatsApp, pay by transfer or Paystack link, and we deliver hot.`,
      },
      {
        path: '/delivery',
        title: 'Delivery areas and fees',
        text: `## Delivery areas and fees
We deliver every day from 10am to 9:30pm.
- Surulere: ${naira(1000)}, about 30 minutes.
- Yaba: ${naira(1500)}, about 45 minutes.
- Ikeja: ${naira(2000)}, about 60 minutes.
- Lekki Phase 1: ${naira(2500)}, about 90 minutes depending on traffic.
We don’t deliver to Ikorodu, Badagry or the mainland outskirts yet. Pickup is free at our Bode Thomas Street kitchen.

## Bulk and party orders
For parties of 30 people or more, order at least 48 hours ahead. Party packs start at ${naira(85000)} for 20 plates of jollof with chicken. Our events manager will call you to confirm.`,
      },
      {
        path: '/hours',
        title: 'Opening hours',
        text: `## Opening hours
Monday to Saturday: 9am to 10pm.
Sunday: 12pm to 8pm.
Public holidays: 12pm to 6pm.
Last delivery orders are taken 30 minutes before closing.`,
      },
      {
        path: '/payment',
        title: 'Payment',
        text: `## How to pay
You can pay by bank transfer, debit card or a Paystack payment link we send on WhatsApp. Cash is accepted for pickup only. We don’t accept cheques.
Orders are prepared once payment is confirmed. For party orders we take a 50% deposit.`,
      },
      {
        path: '/about',
        title: 'About us',
        text: `## About Iya Bisi
Iya Bisi (Mrs Abisola Adeyemi) trained as a caterer in Ibadan and cooked for weddings for ten years before opening the kitchen. Our team of 12 cooks with no MSG and we use fresh peppers from Mile 12 market every morning.

## Find us
14B Bode Thomas Street, Surulere, Lagos. Call or WhatsApp +234 803 000 1122.`,
      },
    ],
    files: [
      {
        title: 'Allergy and ingredients guide.pdf',
        text: `## Allergens
Our egusi soup and efo riro contain ground crayfish (shellfish). Suya spice contains groundnuts (peanuts). Moi moi contains egg in the "with egg" option.
## Vegetarian options
Ask for vegetarian jollof, fried plantain (dodo), moi moi without fish, and beans and plantain. Our ofada stew is made with assorted meat and is not vegetarian.`,
      },
    ],
    catalog: {
      title: 'Menu 2026',
      header: ['Name', 'Price', 'Category', 'Description'],
      rows: [
        ['Jollof Rice & Chicken', 3500, 'Rice', 'Smoky party jollof with grilled chicken and dodo'],
        ['Fried Rice & Chicken', 3500, 'Rice', 'Nigerian fried rice with mixed vegetables'],
        [
          'Ofada Rice & Ayamase',
          4000,
          'Rice',
          'Local ofada rice with green pepper sauce and assorted meat',
        ],
        ['White Rice & Stew', 2800, 'Rice', 'With beef or chicken'],
        ['Coconut Rice & Fish', 4200, 'Rice', 'Coconut rice with grilled croaker'],
        ['Pounded Yam & Egusi', 4500, 'Swallow', 'Egusi with spinach, beef and stockfish'],
        ['Amala & Ewedu with Gbegiri', 3800, 'Swallow', 'Abula combo with assorted meat'],
        ['Eba & Okra Soup', 3500, 'Swallow', 'Okra with seafood'],
        ['Semo & Efo Riro', 3800, 'Swallow', 'Vegetable soup with assorted meat'],
        ['Fufu & Bitterleaf Soup', 4200, 'Swallow', 'Ofe onugbu with goat meat'],
        ['Beans & Plantain', 2500, 'Light meals', 'Ewa agoyin with fried plantain'],
        ['Moi Moi', 800, 'Sides', 'Steamed bean pudding with egg and fish'],
        ['Fried Plantain (Dodo)', 1000, 'Sides', 'Ripe plantain, fried'],
        ['Peppered Gizzard', 2500, 'Sides', 'Spicy chicken gizzard'],
        ['Asun', 4500, 'Grills', 'Spicy grilled goat meat'],
        ['Suya (beef)', 3000, 'Grills', 'Beef suya with onions and yaji'],
        ['Grilled Croaker Fish', 7500, 'Grills', 'Whole croaker with pepper sauce'],
        ['Pepper Soup (goat)', 3500, 'Soups', 'Goat meat pepper soup'],
        ['Catfish Pepper Soup', 5500, 'Soups', 'Point-and-kill catfish'],
        [
          'Small Chops Platter',
          6000,
          'Snacks',
          'Puff-puff, samosa, spring rolls and chicken (serves 4)',
        ],
        ['Meat Pie', 900, 'Snacks', 'Freshly baked'],
        ['Zobo (50cl)', 700, 'Drinks', 'Hibiscus drink with ginger and pineapple'],
        ['Chapman (50cl)', 1500, 'Drinks', 'Nigerian Chapman cocktail (no alcohol)'],
        ['Kunu (50cl)', 700, 'Drinks', 'Millet drink'],
        ['Bottled Water (75cl)', 300, 'Drinks', 'Table water'],
      ].map((r) => [r[0], naira(r[1]), r[2], r[3]]),
    },
    qa: [
      [
        'Una dey deliver to Yaba?',
        `Yes o! We deliver to Yaba for ${naira(1500)}, and it takes about 45 minutes.`,
      ],
      [
        'Do you deliver to Lekki?',
        `Yes, we deliver to Lekki Phase 1 for ${naira(2500)}. It takes about 90 minutes depending on traffic.`,
      ],
      [
        'Do you have vegetarian food?',
        'Yes: vegetarian jollof, beans and plantain, dodo and moi moi without fish.',
      ],
      [
        'Can I order for a party?',
        `Yes. Order at least 48 hours ahead for 30+ people. Party packs start at ${naira(85000)} for 20 plates.`,
      ],
      [
        'How do I pay?',
        'Bank transfer, card or a Paystack link we send you. Cash only for pickup.',
      ],
      [
        'Is your food spicy?',
        'Most dishes are medium spicy. Tell us "less pepper" and we’ll adjust.',
      ],
      ['Do you use MSG?', 'No, we cook without MSG or seasoning cubes in most dishes.'],
      ['Where is your kitchen?', '14B Bode Thomas Street, Surulere, Lagos. Pickup is free.'],
      ['How long does delivery take?', 'About 30–90 minutes depending on your area and traffic.'],
      [
        'Can I schedule an order for later?',
        'Yes, tell us the time you want it delivered, up to 2 days ahead.',
      ],
      [
        'Do you cater for corporate lunches?',
        'Yes, we deliver office lunch packs Monday to Friday. Minimum 10 packs.',
      ],
      [
        'Is there a minimum order?',
        `No minimum for pickup. Delivery orders should be at least ${naira(3000)}.`,
      ],
      ['Una open on Sunday?', 'Yes, Sunday 12pm to 8pm.'],
      ['Do you sell small chops?', `Yes, a small chops platter for 4 people is ${naira(6000)}.`],
    ],
    unanswered: [
      ['Do you have jollof spaghetti?', 3],
      ['Do you sell gala?', 1],
      ['Can I pay with crypto?', 2],
      ['Do una get shawarma?', 4],
      ['Do you deliver to Ajah?', 5],
    ],
    suggested: [
      [
        'Do you offer discounts for regular customers?',
        'Tell us you’re a regular when you order: we give loyalty discounts on party packs.',
      ],
    ],
  },

  'greenbasket-supermarket': {
    bot: {
      name: 'GreenBasket Helper',
      greeting: 'Hi! Welcome to GreenBasket Supermarket, Wuse 2. Looking for something today?',
      tone: 'professional',
      instructions:
        'When an item is out of stock, offer the closest alternative from the catalogue.',
    },
    site: 'https://greenbasket.ng',
    pages: [
      {
        path: '/',
        title: 'GreenBasket Supermarket | Fresh groceries in Wuse 2, Abuja',
        text: `## Fresh groceries, delivered across Abuja
GreenBasket is a family-owned supermarket on Aminu Kano Crescent, Wuse 2, Abuja. Fresh produce arrives daily from farms in Jos and Kaduna.
## Shop online
Order on WhatsApp or our website and get same-day delivery when you order before 4pm.`,
      },
      {
        path: '/delivery',
        title: 'Delivery',
        text: `## Delivery across Abuja
Same-day delivery for orders placed before 4pm.
- Wuse, Maitama, Garki, Asokoro: ${naira(1500)}.
- Jabi, Utako, Wuye, Gwarinpa: ${naira(2000)}.
- Lugbe, Kubwa, Lokogoma: ${naira(3000)}.
Free delivery on orders above ${naira(50000)} within Wuse, Maitama, Garki and Asokoro.`,
      },
      {
        path: '/hours',
        title: 'Store hours',
        text: `## Store hours
Monday to Saturday 8am to 9pm. Sunday 11am to 7pm. Open on most public holidays from 11am to 5pm.`,
      },
      {
        path: '/returns',
        title: 'Returns and refunds',
        text: `## Returns and refunds
Unopened items can be returned within 7 days with your receipt. Fresh produce, meat and frozen items can’t be returned, but if something arrives damaged or spoiled, send a photo within 24 hours and we’ll replace it or refund you.`,
      },
      {
        path: '/promotions',
        title: 'This week’s promotions',
        text: `## Weekly promotions
- 10% off all Peak and Three Crowns milk this week.
- Buy 2 Golden Penny Spaghetti, get 1 free.
- ${naira(1000)} off Mama Gold Rice 25kg.
Promotions run Monday to Sunday while stocks last.`,
      },
    ],
    files: [
      {
        title: 'Loyalty card terms.docx',
        text: `## GreenBasket loyalty card
Earn 1 point for every ${naira(1000)} spent. 100 points = ${naira(1000)} off. Points expire after 12 months. Register with your phone number at any till or on WhatsApp.`,
      },
    ],
    catalog: {
      title: 'Product list',
      header: ['Name', 'Price', 'Category', 'Stock'],
      rows: [
        ['Mama Gold Rice 25kg', 58000, 'Grains', 24],
        ['Royal Stallion Rice 10kg', 24500, 'Grains', 31],
        ['Ofada Rice 5kg', 11000, 'Grains', 12],
        ['Honeywell Semovita 2kg', 3600, 'Grains', 40],
        ['Golden Penny Spaghetti 500g', 1150, 'Pasta', 120],
        ['Indomie Chicken 70g (carton of 40)', 9800, 'Noodles', 35],
        ['Indomie Onion Chicken 70g', 260, 'Noodles', 300],
        ['Dangote Sugar 500g', 1300, 'Baking', 80],
        ['Golden Penny Flour 2kg', 3900, 'Baking', 45],
        ['Peak Milk Powder 400g', 4600, 'Dairy', 60],
        ['Three Crowns Milk 380g', 3200, 'Dairy', 55],
        ['Hollandia Yoghurt 1L', 2900, 'Dairy', 28],
        ['Eggs (crate of 30)', 5200, 'Dairy', 40],
        ['Kerrygold Butter 227g', 5900, 'Dairy', 0],
        ['Blue Band Margarine 450g', 2400, 'Dairy', 33],
        ['Tomatoes (1kg)', 2200, 'Fresh produce', 90],
        ['Red bell pepper / tatashe (1kg)', 3000, 'Fresh produce', 50],
        ['Scotch bonnet / ata rodo (500g)', 1800, 'Fresh produce', 40],
        ['Onions (1kg)', 1600, 'Fresh produce', 100],
        ['Irish potatoes (2kg)', 3500, 'Fresh produce', 60],
        ['Yam tuber (medium)', 4500, 'Fresh produce', 70],
        ['Plantain (bunch of 5)', 3000, 'Fresh produce', 45],
        ['Ugu leaves (bunch)', 800, 'Fresh produce', 30],
        ['Bananas (bunch)', 1500, 'Fresh produce', 35],
        ['Pineapple', 1800, 'Fresh produce', 25],
        ['Watermelon', 3500, 'Fresh produce', 20],
        ['Oranges (bag of 10)', 2000, 'Fresh produce', 40],
        ['Avocado (each)', 900, 'Fresh produce', 60],
        ['Carrots (1kg)', 2000, 'Fresh produce', 30],
        ['Cabbage', 1500, 'Fresh produce', 25],
        ['Whole chicken (1.2kg, frozen)', 8500, 'Meat & fish', 30],
        ['Chicken thighs (1kg)', 6800, 'Meat & fish', 22],
        ['Beef (1kg)', 7500, 'Meat & fish', 18],
        ['Goat meat (1kg)', 9000, 'Meat & fish', 10],
        ['Titus fish (1kg)', 6500, 'Meat & fish', 15],
        ['Croaker fish (1kg)', 7000, 'Meat & fish', 12],
        ['Prawns (500g)', 9500, 'Meat & fish', 8],
        ['Turkey wings (1kg)', 8200, 'Meat & fish', 14],
        ['Power Oil 3L', 9800, 'Oils', 26],
        ['Kings Vegetable Oil 1L', 3600, 'Oils', 40],
        ['Palm oil 1L', 2800, 'Oils', 35],
        ['Knorr Chicken Cubes (50)', 1900, 'Seasoning', 70],
        ['Maggi Star (100)', 2700, 'Seasoning', 60],
        ['Curry powder 50g', 600, 'Seasoning', 50],
        ['Dangote Salt 500g', 450, 'Seasoning', 90],
        ['Nescafé Classic 200g', 6900, 'Beverages', 20],
        ['Lipton Yellow Label (100 bags)', 3400, 'Beverages', 25],
        ['Milo 500g refill', 4300, 'Beverages', 42],
        ['Bournvita 500g refill', 4100, 'Beverages', 38],
        ['Coca-Cola 50cl (pack of 12)', 6000, 'Beverages', 30],
        ['Eva Water 75cl (pack of 12)', 3300, 'Beverages', 50],
        ['Chivita 100% Orange 1L', 2600, 'Beverages', 36],
        ['Malta Guinness (pack of 6)', 4200, 'Beverages', 28],
        ['Hypo Bleach 1L', 1300, 'Household', 40],
        ['Ariel Detergent 2kg', 7900, 'Household', 22],
        ['Morning Fresh 500ml', 1700, 'Household', 45],
        ['Tissue paper (10 rolls)', 4200, 'Household', 30],
        ['Dettol 500ml', 3500, 'Household', 25],
        ['Pampers Size 3 (54)', 16500, 'Baby', 12],
        ['Cerelac Wheat 400g', 4800, 'Baby', 20],
      ].map((r) => [r[0], naira(r[1]), r[2], r[3]]),
    },
    qa: [
      [
        'Do you deliver to Gwarinpa?',
        `Yes, delivery to Gwarinpa is ${naira(2000)}. Order before 4pm for same-day delivery.`,
      ],
      [
        'Is delivery free?',
        `Free within Wuse, Maitama, Garki and Asokoro for orders above ${naira(50000)}.`,
      ],
      [
        'Do you have Kerrygold butter?',
        'Kerrygold is out of stock right now. Blue Band Margarine 450g is available as an alternative.',
      ],
      [
        'Can I return items?',
        'Unopened items within 7 days with a receipt. Damaged fresh items: send a photo within 24 hours.',
      ],
      ['What are your opening hours?', 'Mon–Sat 8am–9pm, Sunday 11am–7pm.'],
      [
        'How does the loyalty card work?',
        `1 point per ${naira(1000)} spent; 100 points = ${naira(1000)} off.`,
      ],
      [
        'Do you sell in bulk to restaurants?',
        'Yes, we supply restaurants and offices. Ask for our wholesale price list.',
      ],
      ['Can I pay on delivery?', 'Yes, by POS or transfer when your order arrives (Abuja only).'],
      [
        'Where are you located?',
        'Aminu Kano Crescent, Wuse 2, Abuja, opposite the Banex junction.',
      ],
      ['Do you have fresh fish?', 'Yes: titus, croaker and prawns, cleaned and cut on request.'],
      [
        'What promotions are on this week?',
        '10% off Peak and Three Crowns milk, buy 2 get 1 free on Golden Penny Spaghetti, and ₦1,000 off Mama Gold Rice 25kg.',
      ],
      ['Do you sell baby food?', 'Yes, Cerelac and other baby foods, plus Pampers.'],
      [
        'Can I order on WhatsApp?',
        'Yes, send your list on WhatsApp and we’ll confirm prices and stock.',
      ],
      ['Do you open on public holidays?', 'Most public holidays, 11am to 5pm.'],
    ],
    unanswered: [
      ['Do you sell gas cylinders?', 6],
      ['Do you have gluten-free bread?', 2],
      ['Can I get groceries delivered to Kaduna?', 1],
      ['Do you sell wine?', 3],
    ],
    suggested: [
      [
        'Can someone else pick up my order?',
        'Yes, send their name on WhatsApp and they can collect with your order number.',
      ],
    ],
  },

  'adaeze-couture': {
    bot: {
      name: 'Adaeze Couture Stylist',
      greeting: 'Welcome to Adaeze Couture ✨ How can I help you look amazing today?',
      tone: 'friendly',
      instructions:
        'Encourage booking a fitting for custom pieces. Never promise delivery dates shorter than the policy.',
    },
    site: 'https://adaezecouture.ng',
    pages: [
      {
        path: '/',
        title: 'Adaeze Couture | Bespoke Nigerian fashion, Port Harcourt',
        text: `## Bespoke fashion made in Port Harcourt
Adaeze Couture designs bridal, asoebi and owambe outfits, and ready-to-wear pieces, from our studio in GRA Phase 2, Port Harcourt. Every bespoke piece starts with a fitting.`,
      },
      {
        path: '/bespoke',
        title: 'Bespoke orders',
        text: `## How bespoke orders work
1. Book a fitting (in studio or virtual).
2. Choose your design and fabric. Bring your own fabric or choose from ours.
3. Pay a 60% deposit to start.
4. First fitting after 10 days, final fitting after 3 weeks.
Bespoke dresses take 3–4 weeks. Bridal gowns take 8–10 weeks. Rush orders (2 weeks) cost 30% extra, subject to availability.`,
      },
      {
        path: '/fittings',
        title: 'Fittings',
        text: `## Fitting appointments
Studio fittings: Tuesday to Saturday, 10am to 6pm. A fitting takes about 45 minutes and costs ${naira(10000)}, which is deducted from your order.
Virtual fittings by video call are available for clients outside Port Harcourt; we send a measurement guide first.`,
      },
      {
        path: '/shipping',
        title: 'Shipping',
        text: `## Shipping
Nationwide delivery in 2–4 days via GIG Logistics: ${naira(5000)} within Rivers State, ${naira(8000)} elsewhere in Nigeria. International shipping (UK, US, Canada) by DHL from ${naira(65000)}.`,
      },
    ],
    files: [
      {
        title: 'Size chart.pdf',
        text: `## Size chart (UK sizes)
- Size 8: bust 32, waist 25, hips 35 inches.
- Size 10: bust 34, waist 27, hips 37.
- Size 12: bust 36, waist 29, hips 39.
- Size 14: bust 38, waist 31, hips 41.
- Size 16: bust 40, waist 33, hips 43.
- Size 18: bust 42, waist 35, hips 45.`,
      },
    ],
    catalog: {
      title: 'Ready-to-wear collection',
      header: ['Name', 'Price', 'Category', 'Description'],
      rows: [
        ['Ada Ankara Wrap Dress', 45000, 'Dresses', 'Sizes 8–18; midi length'],
        ['Ifeoma Lace Gown', 120000, 'Dresses', 'Corded lace; sizes 8–16'],
        ['Chidinma Adire Two-piece', 55000, 'Sets', 'Hand-dyed adire; sizes 8–18'],
        ['Kamsi Bubu Kaftan', 38000, 'Kaftans', 'One size, fits 8–20'],
        ['Nneka Peplum Top', 28000, 'Tops', 'Ankara; sizes 8–16'],
        ['Ebube Wide-leg Trousers', 32000, 'Bottoms', 'Linen; sizes 8–18'],
        ['Oge Asoebi Package', 95000, 'Asoebi', 'Sewing only, per guest, with fitting'],
        ['Zara Bridal Reception Gown', 650000, 'Bridal', 'Bespoke; from'],
        ['Amara Traditional Wedding Set', 420000, 'Bridal', 'Bespoke; george or akwete'],
        ['Kosi Men’s Senator Suit', 60000, 'Menswear', 'Bespoke; sizes S–XXL'],
        ['Obi Agbada', 150000, 'Menswear', 'Bespoke, with embroidery'],
        ['Gele (pre-tied)', 15000, 'Accessories', 'Matches any outfit'],
        ['Beaded Clutch', 22000, 'Accessories', 'Handmade'],
        ['Coral Bead Set', 48000, 'Accessories', 'Necklace and earrings'],
        ['Alteration (per item)', 8000, 'Services', 'From'],
      ].map((r) => [r[0], naira(r[1]), r[2], r[3]]),
    },
    qa: [
      [
        'How long does a custom dress take?',
        'Bespoke dresses take 3–4 weeks; bridal gowns 8–10 weeks. Rush orders (2 weeks) cost 30% extra.',
      ],
      ['How much is a fitting?', `${naira(10000)}, deducted from your order.`],
      ['Can I bring my own fabric?', 'Yes, you can bring your own fabric or choose from ours.'],
      ['Do you ship to the UK?', `Yes, by DHL from ${naira(65000)}.`],
      ['Do you do virtual fittings?', 'Yes, by video call. We send you a measurement guide first.'],
      ['What deposit do I pay?', 'A 60% deposit starts your order; balance at final fitting.'],
      ['Do you make men’s clothes?', 'Yes: senator suits and agbada, made to measure.'],
      ['What sizes do you have?', 'Ready-to-wear runs UK 8 to 18; kaftans are one size.'],
      ['Where is your studio?', 'GRA Phase 2, Port Harcourt. Fittings Tue–Sat 10am–6pm.'],
      [
        'Do you sew asoebi for guests?',
        `Yes, ${naira(95000)} per guest for sewing, including a fitting.`,
      ],
      [
        'Can I return a ready-to-wear item?',
        'Exchanges within 5 days if unworn with tags; bespoke pieces can’t be returned.',
      ],
      ['Do you do alterations?', `Yes, from ${naira(8000)} per item.`],
    ],
    unanswered: [
      ['Do you rent out wedding dresses?', 4],
      ['Can you make a dress in 1 week?', 3],
      ['Do you train apprentices?', 1],
    ],
    suggested: [
      [
        'Can I see your bridal portfolio?',
        'Yes, ask us on WhatsApp and we’ll send our latest bridal lookbook.',
      ],
    ],
  },

  'prime-realty-ng': {
    bot: {
      name: 'Prime Realty Concierge',
      greeting:
        'Hello, welcome to Prime Realty NG. Are you looking to rent, buy or invest in Lekki?',
      tone: 'professional',
      instructions:
        'Ask for budget, preferred area and move-in date before suggesting properties. Offer to book a viewing.',
    },
    site: 'https://primerealty.ng',
    pages: [
      {
        path: '/',
        title: 'Prime Realty NG | Homes in Lekki, Ikoyi and VI',
        text: `## Find your next home in Lekki
Prime Realty NG helps families and investors rent and buy verified properties in Lekki, Ikoyi, Victoria Island and Ajah. Every listing is inspected by our team and title documents are verified.`,
      },
      {
        path: '/renting',
        title: 'Renting with Prime Realty',
        text: `## Renting
Rent in Lagos is usually paid yearly. Expect to pay: 1 year’s rent, 10% agency fee, 10% legal fee and a refundable caution deposit (usually 10%). Service charge is billed separately by the estate.
We don’t charge inspection fees.`,
      },
      {
        path: '/buying',
        title: 'Buying property',
        text: `## Buying
We help you verify title (Governor’s Consent, C of O, deed of assignment), negotiate, and close with a lawyer. Our fee for buyers is 5% of the purchase price, paid on completion. Mortgage options are available through partner banks for buyers with proof of income.`,
      },
      {
        path: '/viewings',
        title: 'Book a viewing',
        text: `## Viewings
Viewings run Monday to Saturday, 9am to 5pm. Weekend viewings are popular, so book 2 days ahead. Bring a valid ID. Virtual video tours are available for diaspora clients.`,
      },
    ],
    files: [
      {
        title: 'Tenant application checklist.pdf',
        text: `## What you need to apply
- Valid ID (NIN slip, passport or driver’s licence).
- Employment letter or business registration (CAC).
- Last 6 months bank statements.
- Two references, one of them your current landlord.
Approval usually takes 3–5 working days.`,
      },
    ],
    catalog: {
      title: 'Current listings',
      header: ['Name', 'Price', 'Category', 'Description'],
      rows: [
        [
          '3-bed terrace, Chevron Drive, Lekki',
          `${naira(9500000)}/year`,
          'For rent',
          'Serviced, 24h power, pool, BQ',
        ],
        [
          '2-bed flat, Lekki Phase 1',
          `${naira(6500000)}/year`,
          'For rent',
          'Fully fitted kitchen, gym',
        ],
        [
          '4-bed semi-detached, Ikate',
          `${naira(14000000)}/year`,
          'For rent',
          'Gated estate, BQ, 2 parking',
        ],
        [
          '1-bed apartment, Oniru',
          `${naira(4800000)}/year`,
          'For rent',
          'Serviced, close to the beach',
        ],
        [
          '5-bed detached, Banana Island',
          `${naira(1200000000)}`,
          'For sale',
          'Governor’s Consent; cinema and pool',
        ],
        [
          '4-bed terrace, Ikoyi',
          `${naira(450000000)}`,
          'For sale',
          'Off-plan; 30% deposit, 18-month payment plan',
        ],
        [
          '3-bed apartment, Osapa London',
          `${naira(180000000)}`,
          'For sale',
          'C of O; completed 2025',
        ],
        [
          'Plot 600 sqm, Ibeju-Lekki',
          `${naira(25000000)}`,
          'For sale',
          'Excision; near the Dangote refinery road',
        ],
        [
          '2-bed short-let, VI',
          `${naira(150000)}/night`,
          'Short-let',
          'Minimum 2 nights; Wi-Fi, Netflix',
        ],
        [
          'Office space 200 sqm, Admiralty Way',
          `${naira(35000000)}/year`,
          'Commercial',
          'Open plan, 6 parking',
        ],
      ],
    },
    qa: [
      ['Do you charge inspection fees?', 'No, viewings are free.'],
      [
        'What fees do I pay when renting?',
        'One year’s rent plus 10% agency, 10% legal and a refundable caution deposit (usually 10%). Service charge is separate.',
      ],
      [
        'Can I pay rent monthly?',
        'Most landlords want yearly rent. A few serviced apartments accept quarterly payments; ask us which.',
      ],
      [
        'Do you have short-lets?',
        `Yes, a 2-bed short-let in VI from ${naira(150000)} per night, minimum 2 nights.`,
      ],
      [
        'Can you help me get a mortgage?',
        'Yes, through partner banks if you have proof of income.',
      ],
      [
        'How long does tenant approval take?',
        'Usually 3–5 working days after you submit the documents.',
      ],
      [
        'Do you sell land?',
        `Yes, e.g. a 600 sqm plot in Ibeju-Lekki for ${naira(25000000)} with excision.`,
      ],
      ['Can I view a property virtually?', 'Yes, we do video tours for clients abroad.'],
      ['What is your buyer’s fee?', '5% of the purchase price, paid on completion.'],
      [
        'Are your properties verified?',
        'Yes, our team inspects every property and verifies title documents.',
      ],
      ['Which areas do you cover?', 'Lekki, Ikoyi, Victoria Island and Ajah.'],
      [
        'Do you manage properties for landlords?',
        'Yes: rent collection, maintenance and tenant screening for 10% of annual rent.',
      ],
    ],
    unanswered: [
      ['Do you have properties in Abuja?', 5],
      ['Can I pay rent with my pension?', 1],
      ['Do you accept dollars?', 2],
    ],
    suggested: [
      [
        'Is the 2-bed in Lekki Phase 1 still available?',
        'Yes, as of this week. Book a viewing and we’ll confirm on the day.',
      ],
    ],
  },

  'summit-air-heating-cooling': {
    bot: {
      name: 'Summit Air Receptionist',
      greeting:
        'Thanks for contacting Summit Air Heating & Cooling. How can we help with your AC or heating today?',
      tone: 'professional',
      instructions:
        'For no-cooling or no-heat emergencies, offer same-day service and capture the address. Give price ranges, never exact quotes for repairs.',
    },
    site: 'https://summitairhvac.com',
    pages: [
      {
        path: '/',
        title: 'Summit Air Heating & Cooling | Dallas HVAC repair and installation',
        text: `## Dallas–Fort Worth HVAC since 2011
Summit Air repairs, maintains and installs air conditioners, heat pumps and furnaces across Dallas, Plano, Richardson, Garland and Irving. Licensed (TACLA #00000), insured, and NATE-certified technicians.`,
      },
      {
        path: '/services',
        title: 'Services and pricing',
        text: `## Pricing
- Diagnostic visit: ${dollars(89)}, waived if you go ahead with the repair.
- AC tune-up: ${dollars(129)}.
- Furnace tune-up: ${dollars(119)}.
- Refrigerant recharge: ${dollars(250)}–${dollars(600)} depending on type and amount.
- Capacitor replacement: ${dollars(180)}–${dollars(320)}.
- Blower motor replacement: ${dollars(450)}–${dollars(900)}.
- New AC system installation: ${dollars(6500)}–${dollars(14000)}, financing available.`,
      },
      {
        path: '/emergency',
        title: 'Emergency service',
        text: `## 24/7 emergency service
No cooling in a Texas summer is an emergency. We offer same-day service 7 days a week, and after-hours emergency calls from 8pm to 7am for an extra ${dollars(99)} fee. Call us any time.`,
      },
      {
        path: '/maintenance-plan',
        title: 'Comfort Club maintenance plan',
        text: `## Comfort Club
${dollars(179)} per year (or ${dollars(15)} per month): two tune-ups a year (spring AC, fall heating), 15% off repairs, priority scheduling and no overtime fees.`,
      },
      {
        path: '/financing',
        title: 'Financing',
        text: `## Financing
New systems can be financed for 0% APR for 18 months with approved credit, or as low as ${dollars(99)} per month over 84 months.`,
      },
    ],
    files: [
      {
        title: 'Warranty terms.pdf',
        text: `## Warranty
All repairs carry a 1-year parts and labor warranty. New installations include a 10-year parts warranty from the manufacturer and our 2-year labor warranty when registered within 60 days.`,
      },
    ],
    catalog: {
      title: 'Service menu',
      header: ['Name', 'Price', 'Category', 'Description'],
      rows: [
        ['Diagnostic visit', '$89', 'Repair', 'Waived with repair'],
        ['AC tune-up', '$129', 'Maintenance', '21-point check'],
        ['Furnace tune-up', '$119', 'Maintenance', 'Includes CO test'],
        ['Refrigerant recharge', '$250–$600', 'Repair', 'R-410A or R-454B'],
        ['Capacitor replacement', '$180–$320', 'Repair', 'Same day'],
        ['Contactor replacement', '$150–$280', 'Repair', ''],
        ['Blower motor replacement', '$450–$900', 'Repair', ''],
        ['Thermostat install (smart)', '$249', 'Install', 'Nest or Ecobee'],
        ['Duct cleaning', '$399–$699', 'Indoor air', 'Whole home'],
        ['New AC system (3 ton)', '$6,500–$9,500', 'Install', 'SEER2 16+'],
        ['Heat pump system', '$8,500–$14,000', 'Install', 'Cooling and heating'],
        ['Comfort Club membership', '$179/year', 'Plan', '2 tune-ups a year'],
      ],
    },
    qa: [
      [
        'Do you offer same-day service?',
        'Yes, same-day service 7 days a week, plus 24/7 emergency calls.',
      ],
      [
        'How much is a service call?',
        `A diagnostic visit is ${dollars(89)}, waived if you go ahead with the repair.`,
      ],
      [
        'My AC is blowing warm air, what should I do?',
        'Check the thermostat is on Cool and the air filter is clean. If it still blows warm, we can send a technician today: it’s often a capacitor or refrigerant issue.',
      ],
      ['Do you work in Plano?', 'Yes: Dallas, Plano, Richardson, Garland and Irving.'],
      [
        'Do you offer financing?',
        '0% APR for 18 months with approved credit, or from $99/month over 84 months.',
      ],
      [
        'How much is a new AC?',
        `Typically ${dollars(6500)}–${dollars(14000)} depending on size and efficiency. We give a free in-home estimate.`,
      ],
      [
        'Is there an after-hours fee?',
        `Yes, ${dollars(99)} extra for emergency calls between 8pm and 7am.`,
      ],
      [
        'What does Comfort Club include?',
        'Two tune-ups a year, 15% off repairs, priority scheduling and no overtime fees, for $19/month.',
      ],
      ['Are you licensed?', 'Yes, licensed and insured, with NATE-certified technicians.'],
      ['What warranty do repairs have?', 'One year parts and labor on all repairs.'],
      ['Do you install smart thermostats?', `Yes, Nest or Ecobee installed for ${dollars(249)}.`],
      [
        'Can you clean my ducts?',
        `Yes, whole-home duct cleaning for ${dollars(399)}–${dollars(699)}.`,
      ],
      [
        'Do you service commercial buildings?',
        'We focus on homes and light commercial units up to 10 tons.',
      ],
    ],
    unanswered: [
      ['Do you install mini-splits in garages?', 3],
      ['Can you fix a gas water heater?', 4],
      ['Do you service Fort Worth?', 2],
      ['Do you offer military discounts?', 3],
    ],
    suggested: [
      [
        'How often should I change my air filter?',
        'Every 1–3 months, more often with pets or allergies.',
      ],
    ],
  },

  'harbor-family-dental': {
    bot: {
      name: 'Harbor Dental Front Desk',
      greeting:
        'Hi, thanks for reaching Harbor Family Dental in Tampa! Would you like to book a visit or ask a question?',
      tone: 'professional',
      instructions:
        'Never ask about symptoms or medical history. Offer to book an appointment or connect the patient with our front desk.',
    },
    site: 'https://harborfamilydental.com',
    pages: [
      {
        path: '/',
        title: 'Harbor Family Dental | Family dentist in Tampa, FL',
        text: `## Gentle family dentistry in South Tampa
Harbor Family Dental cares for kids and adults at 2100 S Dale Mabry Hwy, Tampa, FL. New patients welcome.`,
      },
      {
        path: '/hours',
        title: 'Hours and location',
        text: `## Office hours
Monday to Thursday 8am to 5pm, Friday 8am to 2pm, and the first Saturday of each month 9am to 1pm. Free parking behind the building.`,
      },
      {
        path: '/insurance',
        title: 'Insurance and payment',
        text: `## Insurance
We are in-network with Delta Dental PPO, Cigna Dental PPO, MetLife, Aetna PPO and Guardian. We file claims for you. We don’t accept Medicaid at this time.
## Payment
Credit and debit cards, HSA/FSA cards, and CareCredit financing.`,
      },
      {
        path: '/new-patients',
        title: 'New patients',
        text: `## New patient special
New patients without insurance: exam, X-rays and cleaning for ${dollars(149)}. Please arrive 15 minutes early and bring your ID and insurance card.`,
      },
      {
        path: '/services',
        title: 'Services',
        text: `## Services
Cleanings and exams, fillings, crowns, root canals, extractions, Invisalign, teeth whitening and children’s dentistry. Emergency appointments are kept open every weekday.`,
      },
    ],
    files: [
      {
        title: 'Cancellation policy.pdf',
        text: `## Cancellations
Please give at least 24 hours’ notice to cancel or reschedule. Missed appointments without notice may incur a ${dollars(50)} fee.`,
      },
    ],
    catalog: {
      title: 'Self-pay fees',
      header: ['Name', 'Price', 'Category', 'Description'],
      rows: [
        ['New patient exam, X-rays & cleaning', '$149', 'Preventive', 'Self-pay special'],
        ['Routine cleaning', '$110', 'Preventive', ''],
        ['Children’s cleaning', '$85', 'Preventive', 'Under 13'],
        ['Tooth-colored filling', '$180–$280', 'Restorative', 'Per tooth'],
        ['Crown', '$1,100–$1,400', 'Restorative', 'Porcelain'],
        ['Root canal (front tooth)', '$750–$950', 'Endodontics', ''],
        ['Simple extraction', '$175–$250', 'Oral surgery', ''],
        ['Teeth whitening (in-office)', '$399', 'Cosmetic', ''],
        ['Invisalign', '$3,800–$5,500', 'Orthodontics', 'Financing available'],
        ['Emergency visit', '$95', 'Emergency', 'Exam and X-ray'],
      ],
    },
    qa: [
      ['Do you take Delta Dental?', 'Yes, we are in-network with Delta Dental PPO.'],
      ['Do you accept Medicaid?', 'Not at this time.'],
      [
        'How much is a cleaning without insurance?',
        `New patients: exam, X-rays and cleaning for ${dollars(149)}. Routine cleaning is ${dollars(110)}.`,
      ],
      ['Are you open on Saturdays?', 'The first Saturday of each month, 9am to 1pm.'],
      ['Do you see children?', 'Yes, we see kids of all ages.'],
      [
        'Can I get an emergency appointment today?',
        'We keep emergency slots open every weekday. I can help you book one.',
      ],
      ['Do you offer Invisalign?', 'Yes, with financing through CareCredit.'],
      [
        'What is your cancellation policy?',
        'Please give 24 hours’ notice; missed appointments may incur a $50 fee.',
      ],
      [
        'Where are you located?',
        '2100 S Dale Mabry Hwy, Tampa, FL, with free parking behind the building.',
      ],
      ['Can I use my HSA card?', 'Yes, HSA and FSA cards are accepted.'],
      ['Do you do teeth whitening?', `Yes, in-office whitening for ${dollars(399)}.`],
      [
        'What should I bring to my first visit?',
        'Your ID and insurance card; please arrive 15 minutes early.',
      ],
    ],
    unanswered: [
      ['Do you offer sedation dentistry?', 3],
      ['Do you take Humana?', 4],
      ['Do you do dental implants?', 2],
    ],
    suggested: [
      [
        'Do you send appointment reminders?',
        'Yes, by text and email two days and two hours before your visit.',
      ],
    ],
  },
};
