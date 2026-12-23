/**
 * Local, deterministic subject resolver: works out what a post is actually about from its
 * own words, so artwork is chosen by subject and never by category alone.
 * No network, no inference about people.
 *
 * A wrong picture is worse than none, so doubt always resolves to `unknown` => neutral art:
 *  - words with several meanings (`weak`) need a matching category or a second clue
 *  - idioms, place names and negated phrases are removed before matching
 *  - two different subjects in one title cancel out
 *  - bad news (accident, death, theft...) never gets subject artwork
 */
export type SubjectConfidence = 'high' | 'medium' | 'low';
export interface SubjectEvidence {
  field: 'title' | 'summary' | 'subtype' | 'metadata';
  token: string;
}
export interface SubjectMatch {
  /** Stable taxonomy id, e.g. `books.exchange`; `unknown` when confidence is low. */
  primary: string;
  secondary: readonly string[];
  confidence: SubjectConfidence;
  evidence: readonly SubjectEvidence[];
  /** Subjects the post explicitly negates ("no live music"). */
  exclude: readonly string[];
  /** Why there is no subject, when the text did mention one. */
  reason?: 'sensitive' | 'conflict' | 'weak';
}

export interface SubjectInput {
  title: string;
  summary?: string;
  category: string;
  subtype?: string;
  /** Optional structured subject id already present in template data. */
  metadataSubject?: string;
}

interface SubjectDef {
  /** English/transliterated words and phrases, matched on whole tokens (plural `s` allowed). */
  en: string;
  /** English words that often mean something else; see `weak` in the file header. */
  weak?: string;
  /** Malayalam stems matched at the start of a word; a leading `=` requires the whole word. */
  ml?: string;
  mlWeak?: string;
  /** Categories that make the subject more likely. */
  cat?: string;
  /** Broad subjects yield to any specific subject instead of competing with it. */
  broad?: true;
}

const SUBJECTS: Record<string, SubjectDef> = {
  'books.exchange': {
    en: 'book swap|book exchange|book fair|book donation|book sale|used books|second hand books|swap books|old books',
    weak: 'books',
    ml: 'പുസ്തക',
    cat: 'learn event shop help',
  },
  'books.reading': {
    en: 'reading club|book club|reading session|reading group|book reading|book launch|book release|book discussion|poetry reading|library',
    ml: 'വായനശാല|വായനക്കൂട്ട|വായനാദിന|ഗ്രന്ഥശാല',
    mlWeak: 'വായന',
    cat: 'learn event',
  },
  'craft.pottery': {
    en: 'pottery|ceramic|clay workshop|clay modelling|pottery workshop|pottery class|wheel throwing',
    ml: 'മൺപാത്ര|കളിമൺ',
    cat: 'event learn',
  },
  'craft.art': {
    en: 'drawing class|drawing workshop|drawing competition|painting class|painting workshop|painting competition|painting exhibition|sketching|watercolour|watercolor|acrylic painting|art class|art workshop|art exhibition|art camp|calligraphy',
    weak: 'drawing|painting',
    ml: 'ചിത്രരചന|ചിത്രകല|ചിത്രപ്രദർശന|ഡ്രോയിങ|ഡ്രോയിംഗ|പെയിന്റിങ് ക്ലാസ|പെയിന്റിംഗ് ക്ലാസ',
    cat: 'event learn',
  },
  'craft.sewing': {
    en: 'tailoring|stitching|sewing|embroidery|sewing class|stitching class',
    weak: 'tailor',
    ml: 'തയ്യൽ',
    cat: 'service learn',
  },
  'craft.photo': {
    en: 'photography|photo walk|photographer|photo exhibition|photoshoot|photo shoot',
    ml: 'ഫോട്ടോഗ്രാഫ|ഫോട്ടോഗ്രഫ',
    cat: 'event service learn',
  },
  'movement.yoga': {
    en: 'yoga|yoga class|yoga session|yoga teacher|pranayama|surya namaskar',
    weak: 'meditation',
    ml: '=യോഗ|യോഗാ|യോഗ ക്ലാസ|യോഗ പരിശീലന|=പ്രാണായാമം',
    mlWeak: 'ധ്യാന',
    cat: 'fitness event health learn',
  },
  'movement.fitness': {
    en: 'workout|zumba|strength training|crossfit|gym membership|gym trainer|fitness class|personal trainer|weight training',
    weak: 'gym|fitness|exercise',
    ml: 'വ്യായാമ|=ജിം',
    cat: 'fitness',
  },
  'sport.running': {
    en: 'running club|fun run|5k run|10k run|running shoes|half marathon|marathon training|marathon run|city marathon|morning run',
    weak: 'marathon',
    ml: 'മാരത്ത|കൂട്ടയോട്ട',
    cat: 'fitness event game sports',
  },
  'sport.football': {
    en: 'football|soccer|futsal|football match|football tournament|football coaching',
    ml: 'ഫുട്ബോ|കാൽപ്പന്ത',
    cat: 'game sports',
  },
  'sport.cricket': {
    en: 'cricket|cricket match|cricket tournament|cricket coaching|box cricket',
    ml: 'ക്രിക്കറ്റ',
    cat: 'game sports',
  },
  'sport.basketball': {
    en: 'basketball|basketball match|basketball coaching',
    ml: 'ബാസ്കറ്റ്ബോ',
    cat: 'game sports',
  },
  'sport.cycling': {
    en: 'cycling|cycle ride|bicycle ride|cyclothon|cycle rally|cyclist|bicycle for sale',
    weak: 'bicycle|cycle',
    ml: 'സൈക്കിൾ|സൈക്കിള',
    cat: 'fitness event game sports',
  },
  'sport.other': {
    en: 'badminton|tennis|volleyball|kabaddi|chess|carrom|swimming|table tennis|kalaripayattu|karate|martial arts|skating',
    ml: 'ബാഡ്മിന്റ|വോളിബോ|കബഡി|ചെസ്|കാരംസ്|നീന്തൽ|കളരി|കരാട്ടെ|വടംവലി',
    cat: 'game sports fitness',
  },
  'music.live': {
    en: 'live music|music night|music festival|music concert|music class|music lesson|music evening|acoustic|concert|guitar|open mic|singing class|guitar class|guitar lesson|karaoke|jam session|band performance|carnatic|classical music|ghazal|indie music',
    weak: 'music|gig|singing|singer',
    ml: 'ഗാനമേള|സംഗീത ക്ലാസ|സംഗീത സന്ധ്യ|സംഗീതനിശ|സംഗീത നിശ|സംഗീതക്കച്ചേരി|സംഗീത കച്ചേരി|ഗാനസന്ധ്യ|ഗിറ്റാർ',
    mlWeak: 'സംഗീത|=പാട്ട്',
    cat: 'event learn',
  },
  'music.dance': {
    en: 'dance class|dance performance|dance workshop|dance show|bharatanatyam|mohiniyattam|kathakali|kuchipudi|salsa|garba|dandiya',
    weak: 'dance|dancing',
    ml: 'നൃത്ത|ഡാൻസ്|ഭരതനാട്യ|മോഹിനിയാട്ട|തിരുവാതിര',
    cat: 'event learn',
  },
  'culture.stage': {
    en: 'theatre|theater|stand up comedy|standup comedy|comedy show|comedy night|film screening|movie screening|film festival|movie night|magic show|storytelling',
    weak: 'play|drama|movie|film',
    ml: 'നാടക|സിനിമ|ചലച്ചിത്ര|മാജിക്',
    cat: 'event',
  },
  'culture.festival': {
    en: 'onam|vishu|diwali|deepavali|christmas|eid|holi|ganesh chaturthi|temple festival|church feast|new year party|new year eve|pooja|puja|navratri',
    ml: 'ഓണാഘോഷ|ഓണസദ്യ|=ഓണം|=വിഷു|ദീപാവലി|ക്രിസ്മസ്|പെരുന്നാ|ഉത്സവ|=പൂജ|പുതുവത്സര',
    cat: 'event around',
  },
  'pets.animals': {
    en: 'puppy|puppies|kitten|pet adoption|dog adoption|cat adoption|pet grooming|dog training|veterinary|vet clinic|stray dog|aquarium',
    weak: 'dog|cat|pet',
    ml: 'നായ്ക്കുട്ടി|പൂച്ചക്കുട്ടി|വളർത്തുമൃഗ|=നായ|=പൂച്ച|തെരുവുനായ',
    cat: 'help shop',
  },
  'nature.garden': {
    en: 'gardening|plant sale|terrace garden|kitchen garden|plant nursery|sapling|houseplant|indoor plant|potted plant|tree planting',
    weak: 'plants',
    ml: 'പൂന്തോട്ട|=ചെടികൾ|=ചെടി|തൈകൾ|വൃക്ഷത്തൈ|അടുക്കളത്തോട്ട',
    cat: 'shop help learn',
  },
  'community.volunteer': {
    en: 'volunteer|volunteering|cleanup drive|clean up drive|beach cleanup|lake cleanup|blood donation|blood donor|blood needed|donation drive',
    ml: 'സന്നദ്ധ|രക്തദാന|രക്തം ആവശ്യ|ശുചീകരണ',
    cat: 'help',
  },
  'community.lost': {
    en: 'lost item|lost wallet|lost phone|lost dog|lost cat|lost key|lost bag|found wallet|found phone|missing dog|missing cat|missing phone|lost and found',
    weak: 'lost',
    ml: 'നഷ്ടപ്പെട്ട|കളഞ്ഞുപോയ|കളഞ്ഞുകിട്ടി|കാണാനില്ല',
    cat: 'help',
  },
  'community.meet': {
    en: 'meetup|meet up|community gathering|get together|residents meeting|general body meeting',
    ml: 'കൂട്ടായ്മ|=യോഗം|ഒത്തുകൂട',
    cat: 'around event',
    broad: true,
  },
  'family.children': {
    en: 'kids activity|kids activities|children class|kids camp|summer camp|toddler activity|toys for sale|toy sale|used toys|kids workshop',
    weak: 'kids|children|toys',
    ml: 'കളിപ്പാട്ട|ബാലവേദി',
    mlWeak: 'കുട്ടികൾ|കുട്ടികള',
    cat: 'event learn',
    broad: true,
  },
  'food.coffee': {
    en: 'filter coffee|coffee tasting|coffee shop|coffee beans|coffee brewing|new cafe|tea stall|tea shop|cappuccino|espresso|masala chai|cold brew',
    weak: 'coffee|chai|tea|cafe',
    ml: '=കാപ്പി|=ചായ|ചായക്കട|കോഫി',
    cat: 'food',
  },
  'food.meal': {
    en: 'biryani|biriyani|thali|home food|homely food|home cooked|home style lunch|sadya|noodles|tiffin service|lunch box|meals available|lunch menu|dinner buffet|breakfast menu|new restaurant|masala dosa|catering',
    weak: 'lunch|dinner|breakfast|meal|restaurant|food|tiffin',
    ml: 'ഉച്ചഭക്ഷണ|ബിരിയാണി|=ഊണ്|സദ്യ|നാടൻ ഭക്ഷണ|വീട്ടിലെ ഭക്ഷണ',
    mlWeak: 'ഭക്ഷണ|ഹോട്ടൽ',
    cat: 'food',
  },
  'food.pizza': { en: 'pizza|pizzeria', ml: 'പിസ്സ|പിസ', cat: 'food' },
  'food.cake': {
    en: 'birthday cake|cupcake|custom cake|wedding cake|homemade cake|home made cake|plum cake|cake order',
    weak: 'cake',
    ml: 'കേക്ക',
    cat: 'food',
  },
  'food.bakery': {
    en: 'bakery|baking class|home baker|home baked|pastry|sourdough|fresh bread|cookies',
    weak: 'bread|baking',
    ml: 'ബേക്കറി',
    cat: 'food',
  },
  'food.market': {
    en: 'fruit market|farmers market|vegetable market|organic vegetables|fresh vegetables|fresh fruit|vegetables',
    weak: 'fruits|mangoes',
    ml: 'പച്ചക്കറി|പഴങ്ങ|=പഴം|=മാമ്പഴം',
    cat: 'food shop',
  },
  'work.software': {
    en: 'flutter|software developer|web developer|app developer|full stack|frontend developer|backend developer|java developer|python developer|programmer|programming|coding|react developer|angular developer|software engineer|hackathon|flutter developer|python course|web development|devops|data science',
    weak: 'developer|software|python',
    ml: 'സോഫ്റ്റ്വെയർ|പ്രോഗ്രാമിങ|പ്രോഗ്രാമിംഗ|പ്രോഗ്രാമർ|ഡെവലപ്പർ',
    cat: 'job learn tech',
  },
  'work.retail': {
    en: 'cashier|sales staff|shop assistant|sales executive|store staff|showroom staff|salesman|salesgirl',
    weak: 'retail',
    ml: 'സെയിൽസ്|കാഷ്യർ',
    cat: 'job',
  },
  'work.trade': {
    en: 'electrician|plumber|carpenter|welder|plumbing|handyman|electrical work|carpentry|bike mechanic|car mechanic',
    weak: 'mechanic',
    ml: 'ഇലക്ട്രീഷ്യ|പ്ലംബ|മെക്കാനിക്ക|ആശാരി|വെൽഡ',
    cat: 'job service auto',
  },
  'work.general': {
    en: 'hiring|we are hiring|vacancy|vacancies|job vacancy|job opening|recruitment|part time job|walk in interview|staff wanted|staff needed',
    weak: 'job|jobs',
    ml: 'തൊഴിലവസര|ജോലി ഒഴിവ|ജോലി അവസര',
    mlWeak: 'ജോലി|ഒഴിവ്|തൊഴിൽ',
    cat: 'job',
    broad: true,
  },
  'learning.language': {
    en: 'spoken english|language course|english class|hindi class|malayalam class|kannada class|language exchange|ielts|german class',
    ml: 'ഭാഷാ പഠന|ഭാഷാ ക്ലാസ|സ്പോക്കൺ',
    cat: 'learn',
  },
  'learning.school': {
    en: 'tuition|home tuition|maths class|science class|coaching class|exam coaching|entrance coaching|scholarship|study group|tuition centre',
    weak: 'exam|examination|school',
    ml: 'ട്യൂഷ|പഠന ക്ലാസ',
    mlWeak: 'പഠന|പരീക്ഷ',
    cat: 'learn',
    broad: true,
  },
  'business.network': {
    en: 'founders|startup meetup|founder meetup|founder workshop|entrepreneur|pitch night|startup pitch|business networking|networking event|networking meetup',
    weak: 'founder|startup|networking',
    ml: 'സംരംഭക|സ്റ്റാർട്ടപ്പ',
    cat: 'biz event business',
  },
  'business.supply': {
    en: 'bulk order|supplier|wholesale|distributor',
    weak: 'packaging',
    ml: 'വിതരണക്കാ|മൊത്തവ്യാപാര',
    cat: 'biz',
  },
  'shop.clothing': {
    en: 'clothing|apparel|dresses|dress material|saree|kurta|kurti|boutique|garment|churidar|handloom',
    weak: 'shirt|dress',
    ml: 'വസ്ത്ര|=സാരി|സാരികൾ|ചുരിദാർ',
    cat: 'shop',
  },
  'shop.electronics': {
    en: 'electronics|phone sale|mobile phone|iphone|used phone|smartphone|television|used laptop|laptop for sale|refrigerator|washing machine for sale',
    ml: 'ഇലക്ട്രോണിക്സ|മൊബൈൽ',
    cat: 'shop',
  },
  'shop.general': {
    en: 'garage sale|flea market|clearance sale|shopping festival|yard sale|pop up shop|festive sale',
    cat: 'shop',
    broad: true,
  },
  'service.repair': {
    en: 'ac service|appliance repair|repair service|phone repair|laptop repair|mobile repair|ac repair|washing machine repair|fridge repair|home repair',
    weak: 'repair|maintenance|servicing',
    ml: 'റിപ്പയ',
    mlWeak: 'അറ്റകുറ്റപ്പണി',
    cat: 'service',
  },
  'service.beauty': {
    en: 'haircut|salon|beauty parlour|beauty service|hair spa|barber|spa',
    weak: 'facial',
    ml: 'ബ്യൂട്ടി|സലൂൺ',
    cat: 'beauty',
  },
  'service.makeup': {
    en: 'bridal makeup|makeup artist|lipstick',
    weak: 'makeup|cosmetics',
    ml: 'മേക്കപ്പ',
    cat: 'beauty',
  },
  'health.general': {
    en: 'clinic|health camp|medical camp|eye camp|vaccination|dental camp|doctor|health checkup|physiotherapy',
    weak: 'hospital',
    ml: 'ആരോഗ്യ|മെഡിക്കൽ|ആശുപത്രി|ഡോക്ടർ|വാക്സി',
    cat: 'health',
  },
  'space.property': {
    en: 'room rent|room for rent|room available|house for rent|house for sale|flat for rent|flat for sale|flat available|flatmate|roommate|coworking|co working|1bhk|2bhk|3bhk|1 bhk|2 bhk|3 bhk|independent house|paying guest|villa for sale|plot for sale',
    weak: 'house|apartment|hostel|flat|villa',
    ml: 'വാടക|വീട് വിൽപ്പന|ഫ്ലാറ്റ്',
    mlWeak: '=വീട്',
    cat: 'space',
  },
  'travel.trip': {
    en: 'weekend trip|road trip|trekking|weekend trek|backpacking|tour package|travel group|travel package|day trip|group trip|solo trip|trip to|tour to|trek to',
    weak: 'trip|tour|trek|travel',
    ml: 'വിനോദയാത്ര|ട്രെക്കിങ|ട്രെക്കിംഗ|ടൂർ പാക്കേജ',
    mlWeak: '=യാത്ര|=ടൂർ',
    cat: 'travel',
  },
  'auto.vehicle': {
    en: 'car service|car wash|used car|car rental|car for sale|car for rent|second hand car|self drive car|car accessories',
    weak: 'car|vehicle',
    ml: 'കാർ വിൽപ്പന|കാർ വാടക',
    mlWeak: 'വാഹന|=കാർ',
    cat: 'auto',
  },
  'civic.notice': {
    en: 'government notice|application form|public notice|notification|ration card',
    ml: 'അറിയിപ്പ്|അപേക്ഷ',
    cat: 'notice',
    broad: true,
  },
  'civic.alert': {
    en: 'warning|urgent notice|flood alert|road closed|power cut|water cut|traffic jam|traffic block',
    ml: 'മുന്നറിയിപ്പ്|ജാഗ്രത|ഗതാഗതക്കുരുക്ക',
    cat: 'alert traffic',
  },
  'social.poll': {
    en: 'poll',
    weak: 'vote',
    ml: 'വോട്ടെടുപ്പ്',
    cat: 'poll question',
    broad: true,
  },
};

/** Subjects that lead to the same picture agree with each other instead of conflicting. */
const SAME_PICTURE: Record<string, string> = {
  'books.exchange': 'books',
  'books.reading': 'books',
  'food.cake': 'baking',
  'food.bakery': 'baking',
  'work.trade': 'tools',
  'service.repair': 'tools',
};
const picture = (id: string) => SAME_PICTURE[id] ?? id;

/** Everyday phrases whose words do not mean what the subject list thinks they mean. */
const IDIOMS =
  'tour of duty|house tour|virtual tour|guided tour of the office|car race|race car|car racing|video game|under maintenance|piece of cake|cake walk|' +
  'full house|house full|housefull|housewarming|house warming|open house|power house|light house|in house|house arrest|house help|house keeping|' +
  'dress code|dress rehearsal|dress up|face the music|music to my ears|cook the books|in the books|bread and butter|cup of tea|tea break|coffee table|' +
  'dance floor|photo id|photo copy|id card|drawing room|living and drawing|lucky drawing|real estate developer|property developer|builders and developers|' +
  'power plant|treatment plant|processing plant|power trip|round trip|trip switch|software library|code library|python library|facial recognition|' +
  'movie marathon|coding marathon|makeup exam|make up exam|makeup class|harry potter|good job|great job|nice job|job done|vote of thanks|vote of confidence|' +
  'exercise caution|exercise your|gig economy|gig work|founders day|founder s day|food for thought|food poisoning|road repair|bridge repair|child s play|fair play|' +
  'play store|play arena|play area|ceramic coating|ceramic tile|ceramic tiles|play school|cat and mouse|raining cats and dogs|dog eat dog|lost cause|lost the match|we lost|lost my mind|lost my temper|get lost|' +
  'network marketing|football field|cricket stadium|flat tyre|flat tire|flat rate|flat discount|concert hall|car park|car parking|car pool|carpool|travel agency job|school bus|school zone';
/** Words that name a place when they follow at / near / opposite... or precede road / junction... */
const PLACE =
  'gym|library|cafe|coffee shop|tea shop|bakery|school|hospital|clinic|restaurant|salon|hotel|showroom|garage|house|apartment|theatre|theater|pizzeria|boutique|yoga studio|yoga center|yoga centre|dance studio|music school|football ground|cricket ground|car park|vet clinic|pet shop';
const PLACE_PATTERNS = [
  new RegExp(
    ` (?:at|near|opposite|behind|beside|outside|inside|next to|in front of|close to|across from|from)(?: the| our| my| your| a)?(?: [\\p{L}\\p{N}]+)? (?:${PLACE})(?= )`,
    'gu',
  ),
  /(?: [\p{L}\p{N}]+)? (?:road|street|junction|circle|lane|bus stop|cross|colony gate)(?= )/gu,
  // Malayalam: "<place>യിൽ" (at the ...) and "<place> അടുത്ത് / സമീപം / മുന്നിൽ / എതിർവശം"
  / (?:വായനശാല|ഗ്രന്ഥശാല|ആശുപത്രി|ബേക്കറി|ലൈബ്രറി|ചായക്കട)യിൽ(?= )/gu,
  / [\p{L}\p{M}]+ (?:അടുത്ത്|സമീപം|മുന്നിൽ|മുൻവശം|എതിർവശം|പിന്നിൽ|റോഡ്|ജംഗ്ഷൻ)[\p{L}\p{M}]*(?= )/gu,
];
const IDIOM_PATTERN = new RegExp(` (?:${IDIOMS})(?= )`, 'g');

/** Bad news and disputes: cheerful artwork would be hurtful or misleading. */
const SENSITIVE = new RegExp(
  ' (?:died|dead|death|demise|funeral|condolence|condolences|obituary|in memory of|in loving memory|prayer meeting|passed away|rest in peace|rip|accident|collision|stolen|theft|thief|robbery|robbed|injured|murder|' +
    'assault|killed|suicide|scam|fraud|cheated|caught fire|fire broke|fire accident|landslide|flooded|attacked|attack|harassment|harassed|memorial|tragedy|collapsed|collapse|' +
    'complaint|nuisance|illegal|disturbance|drowned|drowning|arrested|missing (?:person|child|boy|girl|man|woman|student)) ' +
    '| (?:മരണ|മരിച്ച|നിര്യാത|അന്തരിച്ച|അനുശോച|ആദരാഞ്ജലി|അപകട|മോഷണ|മോഷ്ടി|തീപിടി|കാണാതായ|തട്ടിപ്പ|ആക്രമ|പരിക്ക|പരാതി|വെള്ളപ്പൊക്ക|ഉരുൾപൊട്ട)',
);

const CHILLU: Record<string, string> = { ണ്: 'ൺ', ന്: 'ൻ', ര്: 'ർ', ല്: 'ൽ', ള്: 'ൾ' };

/** Search form only; the original text is always what gets rendered. */
function searchForm(text: string): string {
  return text
    .normalize('NFC')
    .replace(/([ണനരലള]്)‍/g, (_, c: string) => CHILLU[c] ?? c)
    .replace(/[​-‍﻿]/g, '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .toLowerCase();
}
const tokens = (text: string) => ' ' + text.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim() + ' ';

const list = (aliases?: string) => (aliases ?? '').split('|').filter(Boolean);
const COMPILED = Object.entries(SUBJECTS).map(([id, def]) => ({
  id,
  broad: !!def.broad,
  cats: (def.cat ?? '').split(' '),
  // Longest phrase first so "book club" is reported before "books".
  en: list(def.en).sort((x, y) => y.length - x.length),
  weak: list(def.weak),
  ml: list(def.ml)
    .map(searchForm)
    .sort((x, y) => y.length - x.length),
  mlWeak: list(def.mlWeak).map(searchForm),
}));
type Compiled = (typeof COMPILED)[number];

interface Hits {
  phrase?: string;
  word?: string;
  weak?: string;
}

/** Best phrase and best single word in one field, so repetition never inflates a score. */
function find(def: Compiled, hay: string): Hits {
  const en = (alias: string) => hay.includes(` ${alias} `) || hay.includes(` ${alias}s `);
  const ml = (stem: string) =>
    stem.startsWith('=') ? hay.includes(` ${stem.slice(1)} `) : hay.includes(` ${stem}`);
  const many = (alias: string) => alias.includes(' ');
  const one = (alias: string) => !alias.includes(' ');
  return {
    phrase: def.en.filter(many).find(en) ?? def.ml.filter(many).find(ml),
    word: def.en.filter(one).find(en) ?? def.ml.filter(one).find(ml),
    weak: def.weak.find(en) ?? def.mlWeak.find(ml),
  };
}
const any = (h: Hits) => h.phrase ?? h.word ?? h.weak;

const NEGATED =
  /(?:^|[^\p{L}])(?:not(?! (?:to|only|just|sure)\b)(?: an?)?|no|without|never|instead of|rather than)\s+((?:[\p{L}\p{N}'-]+\s*){1,3})/gu;
const NEGATED_ML = /([\p{L}\p{M}]+)\s+(?:ഇല്ല|അല്ല|വേണ്ട|ഇല്ലാതെ|ഒഴികെ)(?![\p{L}\p{M}])/gu;

function prepare(text: string): { kept: string; negated: string } {
  let negated = '';
  const drop = (_: string, words: string) => {
    negated += ' ' + words;
    return ' . ';
  };
  const kept = PLACE_PATTERNS.reduce(
    (hay, pattern) => hay.replace(pattern, ' '),
    tokens(text.replace(NEGATED, drop).replace(NEGATED_ML, drop)).replace(IDIOM_PATTERN, ' '),
  );
  return { kept, negated: tokens(negated) };
}

export function resolveSubject(input: SubjectInput): SubjectMatch {
  const titleText = searchForm(input.title);
  const summaryText = searchForm(input.summary ?? '');
  const title = prepare(titleText);
  const summary = prepare(summaryText);
  const subtype = tokens(searchForm((input.subtype ?? '').replace(/_/g, ' ')));
  const exclude: string[] = [];

  const ranked = COMPILED.map((def) => {
    const evidence: SubjectEvidence[] = [];
    const inTitle = find(def, title.kept);
    const inSummary = find(def, summary.kept);
    const negated = any(find(def, title.negated)) ?? any(find(def, summary.negated));
    // "No yoga experience needed" under a yoga title does not negate the title.
    if (negated && !(inTitle.phrase ?? inTitle.word)) {
      exclude.push(def.id);
      return { id: def.id, broad: def.broad, score: 0, titleScore: 0, evidence };
    }
    const fitsCategory = def.cats.includes(input.category);
    let score = 0;
    const add = (field: SubjectEvidence['field'], token: string | undefined, points: number) => {
      if (!token) return;
      score += points;
      evidence.push({ field, token: token.replace(/^=/, '') });
    };
    add('title', any(inTitle), inTitle.phrase ? 6 : inTitle.word || fitsCategory ? 4 : 2);
    const titleScore = score;
    if (input.metadataSubject === def.id) add('metadata', def.id, 8);
    // A weak word alone in the summary is not evidence of anything.
    add(
      'summary',
      inSummary.phrase ?? inSummary.word ?? (titleScore ? inSummary.weak : undefined),
      inSummary.phrase ? 3 : 1,
    );
    add('subtype', any(find(def, subtype)), 3);
    if (score && fitsCategory) score += 1;
    return { id: def.id, broad: def.broad, score, titleScore, evidence };
  })
    .filter((r) => r.score > 0)
    .sort((x, y) => y.score - x.score || (x.id < y.id ? -1 : 1));

  // A specific subject with real evidence beats a broad one ("kids drawing class" is drawing).
  const specific = ranked.filter((r) => !r.broad);
  const pool = specific[0] && specific[0].score >= 4 ? specific : ranked;
  const top = pool[0];
  const rivals = top ? pool.filter((r) => picture(r.id) !== picture(top.id)) : [];
  const lead = top ? top.score - (rivals[0]?.score ?? 0) : 0;

  const declared = !!input.metadataSubject && top?.id === input.metadataSubject;
  let reason: SubjectMatch['reason'];
  if (SENSITIVE.test(tokens(titleText)) || SENSITIVE.test(tokens(summaryText)))
    reason = 'sensitive';
  else if (top && !declared && rivals.some((r) => r.titleScore >= 4)) reason = 'conflict';
  else if (top && (top.score < 4 || lead < 2)) reason = 'weak';

  const confidence: SubjectConfidence =
    !top || reason ? 'low' : top.score >= 6 && lead >= 3 ? 'high' : 'medium';
  return {
    primary: top && confidence !== 'low' ? top.id : 'unknown',
    secondary: ranked
      .filter((r) => r !== top)
      .slice(0, 3)
      .map((r) => r.id),
    confidence,
    evidence: top?.evidence ?? [],
    exclude,
    ...(reason ? { reason } : {}),
  };
}
