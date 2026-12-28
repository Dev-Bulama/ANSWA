/**
 * Funding Finder (D-211): causes an NGO works on and a starter list of well-known funders.
 * The list is a starting point, not a promise: priorities change, so every card says to check the funder's own
 * page before applying. Links go to homepages, not deep pages that move.
 */

/** Causes (key → label + words that signal it in an NGO's own text or a grant call). */
export const CAUSES = {
  education: {
    label: 'Education',
    re: /\b(education|school|literacy|learning|scholarship|teachers?|students?|pupils?)\b/i,
  },
  health: {
    label: 'Health',
    re: /\b(health|clinic|hospital|malaria|hiv|aids|tuberculosis|maternal|nutrition|medical|vaccin\w*)\b/i,
  },
  women: {
    label: 'Women & girls',
    re: /\b(women|girls?|gender|widows?|female|gbv|gender[- ]based)\b/i,
  },
  children: {
    label: 'Children',
    re: /\b(child(?:ren)?|orphans?|kids|infants?|early childhood)\b/i,
  },
  youth: { label: 'Youth', re: /\b(youth|young people|adolescents?|teen\w*)\b/i },
  livelihoods: {
    label: 'Jobs & livelihoods',
    re: /\b(livelihoods?|entrepreneur\w*|jobs?|employment|skills?|vocational|empower\w*|small business\w*|msmes?)\b/i,
  },
  agriculture: {
    label: 'Food & farming',
    re: /\b(agricultur\w*|farm\w*|food security|hunger|crops?)\b/i,
  },
  water: { label: 'Water & sanitation', re: /\b(water|sanitation|wash|boreholes?|hygiene)\b/i },
  climate: {
    label: 'Climate & environment',
    re: /\b(climate|environment\w*|clean energy|solar|renewable|conservation|forest\w*|pollution|waste|recycl\w*)\b/i,
  },
  humanitarian: {
    label: 'Relief & displaced people',
    re: /\b(humanitarian|relief|refugees?|displaced|idps?|disaster|emergency|flood\w*)\b/i,
  },
  disability: {
    label: 'Disability',
    re: /\b(disabilit\w*|disabled|special needs|blind|deaf|wheelchair)\b/i,
  },
  rights: {
    label: 'Rights & good governance',
    re: /\b(human rights|governance|accountability|democracy|justice|civic|transparency|anti[- ]corruption|advocacy)\b/i,
  },
  peace: {
    label: 'Peace & security',
    re: /\b(peace\w*|conflict|violence prevention|security|reconciliation)\b/i,
  },
  mental: {
    label: 'Mental health',
    re: /\b(mental health|psychosocial|trauma|depression|suicide)\b/i,
  },
  elderly: { label: 'Older people', re: /\b(elderly|older people|aged|senior citizens?)\b/i },
  arts: { label: 'Arts & culture', re: /\b(arts?|culture|heritage|music|film|creative)\b/i },
  tech: {
    label: 'Digital & innovation',
    re: /\b(digital|technology|innovation|ict|coding|internet)\b/i,
  },
};
export const CAUSE_KEYS = Object.keys(CAUSES);

/** Causes named in a text, most mentioned first. */
export function causesIn(text) {
  const s = String(text ?? '');
  return CAUSE_KEYS.map((k) => [k, (s.match(new RegExp(CAUSES[k].re.source, 'gi')) ?? []).length])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
}

export const AFRICA = new Set(
  'DZ AO BJ BW BF BI CM CV CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW'.split(
    ' ',
  ),
);

/** Where a funder gives: 'global', 'africa' or ISO country codes. */
export function fundsIn(funder, country) {
  const where = funder.regions;
  if (where.includes('global')) return true;
  if (country && where.includes(country)) return true;
  return Boolean(country && AFRICA.has(country) && where.includes('africa'));
}

/**
 * Starter list of funders. `how`: how organisations usually get funding from them.
 * `open`: whether they take unsolicited applications (false = by invitation or through partners).
 */
export const FUNDERS = [
  {
    key: 'mastercard',
    name: 'Mastercard Foundation',
    type: 'foundation',
    url: 'https://mastercardfdn.org',
    regions: ['africa'],
    causes: ['youth', 'livelihoods', 'education', 'agriculture'],
    open: false,
    how: 'Works mostly with partners it approaches; follow its calls and partner programmes in your country.',
  },
  {
    key: 'tef',
    name: 'Tony Elumelu Foundation',
    type: 'foundation',
    url: 'https://www.tonyelumelufoundation.org',
    regions: ['africa'],
    causes: ['livelihoods', 'youth', 'women'],
    open: true,
    how: 'Yearly entrepreneurship programme with seed funding; partner-funded cohorts for specific groups.',
  },
  {
    key: 'tydanjuma',
    name: 'TY Danjuma Foundation',
    type: 'foundation',
    url: 'https://www.tydanjumafoundation.org',
    regions: ['NG'],
    causes: ['health', 'education', 'livelihoods'],
    open: true,
    how: 'Grants to Nigerian NGOs through published calls for proposals.',
  },
  {
    key: 'macarthur',
    name: 'MacArthur Foundation',
    type: 'foundation',
    url: 'https://www.macfound.org',
    regions: ['global', 'NG'],
    causes: ['rights', 'climate', 'peace'],
    open: false,
    how: 'Mostly by invitation; check its current programmes and Africa office.',
  },
  {
    key: 'ford',
    name: 'Ford Foundation',
    type: 'foundation',
    url: 'https://www.fordfoundation.org',
    regions: ['global', 'africa'],
    causes: ['rights', 'women', 'livelihoods', 'arts'],
    open: true,
    how: 'Accepts short grant inquiries online; West Africa office in Lagos.',
  },
  {
    key: 'gates',
    name: 'Gates Foundation',
    type: 'foundation',
    url: 'https://www.gatesfoundation.org',
    regions: ['global'],
    causes: ['health', 'agriculture', 'education', 'women'],
    open: false,
    how: 'Mainly by invitation; open “Grand Challenges” calls are published on its site.',
  },
  {
    key: 'osf',
    name: 'Open Society Foundations',
    type: 'foundation',
    url: 'https://www.opensocietyfoundations.org',
    regions: ['global', 'africa'],
    causes: ['rights', 'peace', 'arts'],
    open: false,
    how: 'Mostly by invitation; occasional open calls on its grants page.',
  },
  {
    key: 'gfw',
    name: 'Global Fund for Women',
    type: 'foundation',
    url: 'https://www.globalfundforwomen.org',
    regions: ['global'],
    causes: ['women', 'rights'],
    open: true,
    how: 'Grants to women-led groups; follow its open calls.',
  },
  {
    key: 'awdf',
    name: 'African Women’s Development Fund',
    type: 'foundation',
    url: 'https://awdf.org',
    regions: ['africa'],
    causes: ['women', 'health', 'livelihoods', 'rights'],
    open: true,
    how: 'Grants to African women’s organisations through calls for proposals.',
  },
  {
    key: 'segal',
    name: 'Segal Family Foundation',
    type: 'foundation',
    url: 'https://www.segalfamilyfoundation.org',
    regions: ['africa'],
    causes: ['health', 'youth', 'education', 'women'],
    open: true,
    how: 'Funds African-led organisations; introduce your work through its website.',
  },
  {
    key: 'comicrelief',
    name: 'Comic Relief',
    type: 'foundation',
    url: 'https://www.comicrelief.com',
    regions: ['global', 'africa'],
    causes: ['children', 'women', 'mental', 'livelihoods'],
    open: true,
    how: 'Themed funding calls; some only for UK-registered partners.',
  },
  {
    key: 'gif',
    name: 'Global Innovation Fund',
    type: 'foundation',
    url: 'https://www.globalinnovation.fund',
    regions: ['global'],
    causes: ['tech', 'health', 'livelihoods', 'agriculture', 'climate'],
    open: true,
    how: 'Rolling applications for innovations with evidence of impact.',
  },
  {
    key: 'globalgiving',
    name: 'GlobalGiving',
    type: 'platform',
    url: 'https://www.globalgiving.org',
    regions: ['global'],
    causes: CAUSE_KEYS,
    open: true,
    how: 'Crowdfunding for vetted nonprofits: apply to join, then raise from donors worldwide.',
  },
  {
    key: 'undp',
    name: 'UNDP',
    type: 'multilateral',
    url: 'https://www.undp.org',
    regions: ['global'],
    causes: ['livelihoods', 'climate', 'rights', 'peace', 'women'],
    open: true,
    how: 'Calls for proposals for civil society are posted on its country office and procurement pages.',
  },
  {
    key: 'unwomen',
    name: 'UN Women',
    type: 'multilateral',
    url: 'https://www.unwomen.org',
    regions: ['global'],
    causes: ['women', 'rights', 'peace'],
    open: true,
    how: 'Calls for proposals for women’s organisations, often through country offices and trust funds.',
  },
  {
    key: 'unicef',
    name: 'UNICEF',
    type: 'multilateral',
    url: 'https://www.unicef.org',
    regions: ['global'],
    causes: ['children', 'education', 'health', 'water'],
    open: true,
    how: 'Partners with registered NGOs via the UN Partner Portal.',
  },
  {
    key: 'unpp',
    name: 'UN Partner Portal',
    type: 'multilateral',
    url: 'https://www.unpartnerportal.org',
    regions: ['global'],
    causes: CAUSE_KEYS,
    open: true,
    how: 'Register once to see and answer calls for partnership from UN agencies (UNICEF, UNHCR, WFP, UNFPA…).',
  },
  {
    key: 'eu',
    name: 'European Union (Funding & Tenders)',
    type: 'government',
    url: 'https://ec.europa.eu/info/funding-tenders/opportunities/portal',
    regions: ['global'],
    causes: CAUSE_KEYS,
    open: true,
    how: 'EU calls for proposals; for your country also watch the EU Delegation’s page.',
  },
  {
    key: 'afdb',
    name: 'African Development Bank',
    type: 'multilateral',
    url: 'https://www.afdb.org',
    regions: ['africa'],
    causes: ['agriculture', 'climate', 'livelihoods', 'women', 'water'],
    open: false,
    how: 'Mostly through governments and programmes; some funds (e.g. for women entrepreneurs) open calls.',
  },
  {
    key: 'worldbank',
    name: 'World Bank',
    type: 'multilateral',
    url: 'https://www.worldbank.org',
    regions: ['global'],
    causes: ['education', 'health', 'livelihoods', 'climate', 'water'],
    open: false,
    how: 'Funds governments; NGOs usually join as implementing partners of funded projects.',
  },
  {
    key: 'globalfund',
    name: 'The Global Fund',
    type: 'multilateral',
    url: 'https://www.theglobalfund.org',
    regions: ['global'],
    causes: ['health'],
    open: false,
    how: 'HIV, TB and malaria funding through each country’s coordinating mechanism and principal recipients.',
  },
  {
    key: 'giz',
    name: 'GIZ (German cooperation)',
    type: 'government',
    url: 'https://www.giz.de',
    regions: ['global'],
    causes: ['livelihoods', 'climate', 'agriculture', 'peace', 'tech'],
    open: true,
    how: 'Local grants and partnerships through its country offices.',
  },
  {
    key: 'fcdo',
    name: 'UK FCDO',
    type: 'government',
    url: 'https://www.gov.uk/government/organisations/foreign-commonwealth-development-office',
    regions: ['global'],
    causes: ['education', 'health', 'women', 'humanitarian', 'rights'],
    open: false,
    how: 'Mostly through large programmes; local partners join those programmes’ calls.',
  },
  {
    key: 'rotary',
    name: 'The Rotary Foundation',
    type: 'foundation',
    url: 'https://www.rotary.org',
    regions: ['global'],
    causes: ['health', 'water', 'education', 'peace', 'livelihoods'],
    open: false,
    how: 'Grants go through local Rotary clubs: partner with a club near you.',
  },
  {
    key: 'embassies',
    name: 'Embassy small grants',
    type: 'government',
    url: null,
    regions: ['global'],
    causes: CAUSE_KEYS,
    open: true,
    how: 'Many embassies (US, UK, Canada, Japan, Netherlands…) run small community grants: check their websites in your country.',
  },
];
