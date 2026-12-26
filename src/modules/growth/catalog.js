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
  // Care settings (D-207): who buys home care, elder care and care staff. `queries` are the words used for
  // Google Places / web search (one search each); OSM tags cover the free map search.
  {
    key: 'hospital',
    label: 'Hospitals',
    osm: ['["amenity"="hospital"]', '["healthcare"="hospital"]'],
    queries: ['hospitals'],
    pitch: 'discharge planning and arranging care for patients going home',
  },
  {
    key: 'care_home',
    label: 'Nursing, retirement & long-term care homes',
    osm: [
      '["amenity"="nursing_home"]',
      '["healthcare"="nursing_home"]',
      '["social_facility"~"^(nursing_home|assisted_living)$"]',
    ],
    queries: ['nursing homes', 'retirement homes', 'long-term care homes'],
    pitch: 'admission enquiries from families, staffing and extra care for residents',
  },
  {
    key: 'group_home',
    label: 'Group homes',
    osm: ['["social_facility"="group_home"]'],
    queries: ['group homes'],
    pitch: 'support workers, respite and care for residents',
  },
  {
    key: 'rehab',
    label: 'Rehab facilities',
    osm: ['["healthcare"="rehabilitation"]', '["healthcare:speciality"~"rehabilitation"]'],
    queries: ['rehabilitation centres', 'rehab facilities'],
    pitch: 'care at home after discharge and family enquiries',
  },
  {
    key: 'day_program',
    label: 'Adult day programs & day programs for seniors',
    osm: [
      '["social_facility"~"^(day_care|outreach)$"]["social_facility:for"~"senior|disabled"]',
      '["amenity"="social_centre"]["social_facility:for"~"senior"]',
    ],
    queries: ['adult day programs', 'day programs for seniors'],
    pitch: 'family enquiries, care between program days and transport',
  },
  {
    key: 'salon',
    label: 'Salons, barbers, spas & makeup artists',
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
    label: 'Lawyers, accountants & consultants (incl. self-employed)',
    osm: ['["office"~"^(lawyer|accountant|consulting|tax_advisor|insurance)$"]'],
    pitch: 'qualifying new client enquiries and booking consultations',
  },
  {
    key: 'health_pro',
    label: 'Private doctors, therapists & physios',
    osm: [
      '["healthcare"~"^(psychotherapist|physiotherapist|counselling|speech_therapist|optometrist|alternative)$"]',
      '["office"="therapist"]',
    ],
    pitch: 'booking sessions and answering patient questions while they are with a client',
  },
  {
    key: 'creative',
    label: 'Photographers, designers & creatives',
    osm: [
      '["craft"~"^(photographer|photographic_laboratory|graphic_design|signmaker)$"]',
      '["shop"="photo"]',
      '["office"~"^(graphic_design|architect|interior_design)$"]',
    ],
    pitch: 'quotes, booking shoots and sessions, and following up on enquiries',
  },
  {
    key: 'tailor',
    label: 'Tailors & fashion designers',
    osm: ['["craft"~"^(tailor|dressmaker|shoemaker)$"]', '["shop"~"^(tailor|fabric)$"]'],
    pitch: 'measurements, fittings and orders by WhatsApp, and appointment reminders',
  },
  {
    key: 'tutor',
    label: 'Tutors, coaches & trainers',
    osm: [
      '["office"~"^(educational_institution|tutoring|coaching)$"]',
      '["amenity"="prep_school"]',
    ],
    pitch: 'enquiries from parents and students, scheduling lessons and taking payments',
  },
  {
    key: 'trades',
    label: 'Plumbers, electricians & home services',
    osm: [
      '["craft"~"^(plumber|electrician|carpenter|painter|hvac|roofer|tiler|cleaning|gardener)$"]',
    ],
    pitch: 'answering call-out requests fast, quotes, and booking visits',
  },
  {
    key: 'it',
    label: 'IT, web & marketing freelancers',
    osm: ['["office"~"^(it|company|advertising_agency|marketing)$"]', '["craft"="computer"]'],
    pitch: 'qualifying project enquiries and booking discovery calls',
  },
  {
    key: 'events',
    label: 'Event venues & caterers',
    osm: ['["amenity"~"^(events_venue|conference_centre)$"]', '["craft"="caterer"]'],
    pitch: 'quotes and date availability questions',
  },
  {
    key: 'church',
    label: 'Churches & ministries',
    osm: ['["amenity"="place_of_worship"]["religion"="christian"]'],
    pitch: 'programmes, crusades, conventions and special services',
  },
  {
    key: 'nightlife',
    label: 'Lounges, clubs & bars',
    osm: ['["amenity"~"^(nightclub|pub|bar)$"]'],
    pitch: 'weekend shows, live nights and special events',
  },
];

export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryBy = (key) => CATEGORIES.find((c) => c.key === key) ?? null;
