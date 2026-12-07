/**
 * Kinds of business the Growth Agent can look for. `osm` are Overpass tag filters (OpenStreetMap's own
 * classification); `pitch` hints what usually matters to that kind of business, for the email writer.
 */
export const CATEGORIES = [
  {
    key: 'restaurant',
    label: 'Restaurants & cafés',
    osm: ['["amenity"~"^(restaurant|cafe|fast_food|bar)$"]'],
    pitch: 'orders, reservations and menu questions that come in after hours',
  },
  {
    key: 'clinic',
    label: 'Clinics & dentists',
    osm: ['["amenity"~"^(clinic|doctors|dentist|hospital)$"]'],
    pitch: 'appointment bookings, reminders and patient questions',
  },
  {
    key: 'salon',
    label: 'Salons, barbers & spas',
    osm: ['["shop"~"^(hairdresser|beauty|cosmetics)$"]', '["leisure"="spa"]'],
    pitch: 'bookings by WhatsApp and missed calls while hands are busy',
  },
  {
    key: 'hotel',
    label: 'Hotels & guest houses',
    osm: ['["tourism"~"^(hotel|guest_house|motel|hostel|apartment)$"]'],
    pitch: 'room enquiries and bookings at night and on weekends',
  },
  {
    key: 'realestate',
    label: 'Real estate agents',
    osm: ['["office"="estate_agent"]'],
    pitch: 'answering property enquiries fast and booking viewings',
  },
  {
    key: 'school',
    label: 'Schools & training centres',
    osm: ['["amenity"~"^(school|college|kindergarten|language_school|driving_school)$"]'],
    pitch: 'admission enquiries from parents and students',
  },
  {
    key: 'gym',
    label: 'Gyms & fitness studios',
    osm: ['["leisure"="fitness_centre"]'],
    pitch: 'membership enquiries, class bookings and follow-ups',
  },
  {
    key: 'shop',
    label: 'Shops & online stores',
    osm: [
      '["shop"~"^(clothes|boutique|shoes|electronics|mobile_phone|furniture|supermarket|jewelry|bakery)$"]',
    ],
    pitch: 'product questions, orders and payments on WhatsApp and the website',
  },
  {
    key: 'auto',
    label: 'Car dealers & mechanics',
    osm: ['["shop"~"^(car|car_repair|car_parts|tyres)$"]'],
    pitch: 'service bookings and price enquiries',
  },
  {
    key: 'pharmacy',
    label: 'Pharmacies',
    osm: ['["amenity"="pharmacy"]'],
    pitch: 'stock and price questions, and delivery orders',
  },
  {
    key: 'professional',
    label: 'Lawyers, accountants & consultants',
    osm: ['["office"~"^(lawyer|accountant|consulting|tax_advisor|insurance)$"]'],
    pitch: 'qualifying new client enquiries and booking consultations',
  },
  {
    key: 'events',
    label: 'Event venues & caterers',
    osm: ['["amenity"~"^(events_venue|conference_centre)$"]', '["craft"="caterer"]'],
    pitch: 'quotes and date availability questions',
  },
];

export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryBy = (key) => CATEGORIES.find((c) => c.key === key) ?? null;
