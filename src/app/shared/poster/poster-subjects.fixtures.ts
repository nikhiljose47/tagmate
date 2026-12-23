/**
 * Hand-labelled posts for checking the subject resolver. Test-only: imported by specs and the
 * review report, never by the app. `expected` is the subject a person would name;
 * `unknown` means no single subject is clear and neutral artwork is the right answer.
 */
export interface SubjectFixture {
  group: 'clear' | 'malayalam' | 'ambiguous' | 'neutral' | 'holdout' | 'trap';
  category: string;
  title: string;
  summary?: string;
  expected: string;
}

const f = (
  group: SubjectFixture['group'],
  category: string,
  title: string,
  summary: string | undefined,
  expected: string,
): SubjectFixture => ({ group, category, title, summary, expected });

export const SUBJECT_FIXTURES: readonly SubjectFixture[] = [
  // One plainly stated subject
  f('clear', 'event', 'Weekend Book Swap', 'Bring one book, take one home.', 'books.exchange'),
  f(
    'clear',
    'event',
    'Sunday reading club at the library',
    'This month: short stories.',
    'books.reading',
  ),
  f('clear', 'event', 'Community Pottery Morning', 'Clay and tools are provided.', 'craft.pottery'),
  f(
    'clear',
    'learn',
    'Tailoring course for beginners',
    'Machines available on site.',
    'craft.sewing',
  ),
  f('clear', 'event', 'Old town photo walk', 'Any camera or phone is fine.', 'craft.photo'),
  f('clear', 'event', 'Free Yoga in the Park', 'Please bring a mat.', 'movement.yoga'),
  f('clear', 'fitness', 'Morning workout group', 'Meet at the gate at 6.', 'movement.fitness'),
  f('clear', 'game', 'Five-a-side football on Saturday', 'Two players short.', 'sport.football'),
  f('clear', 'game', 'Colony cricket tournament', 'Register your team by Friday.', 'sport.cricket'),
  f('clear', 'event', 'Sunday cycling loop', 'Helmets are required.', 'sport.cycling'),
  f(
    'clear',
    'event',
    'Neighbourhood Music Night',
    'Local musicians play acoustic sets.',
    'music.live',
  ),
  f('clear', 'event', 'Bharatanatyam performance', 'Students of the local academy.', 'music.dance'),
  f('clear', 'food', 'Fresh filter coffee every morning', 'From 6 am.', 'food.coffee'),
  f(
    'clear',
    'food',
    'Home style lunch, monthly plan',
    'Vegetarian and non-vegetarian.',
    'food.meal',
  ),
  f('clear', 'job', 'Flutter developer wanted', 'Two years of experience.', 'work.software'),
  f('clear', 'job', 'Cashier needed', 'Morning shift, six days a week.', 'work.retail'),
  f('clear', 'service', 'Electrician available today', 'Wiring and fan fitting.', 'work.trade'),
  f('clear', 'learn', 'Spoken English for adults', 'Evening batch.', 'learning.language'),
  f('clear', 'space', '2BHK flat for rent', 'Second floor, covered parking.', 'space.property'),
  f('clear', 'auto', 'Used car for sale', 'Single owner.', 'auto.vehicle'),
  f('clear', 'help', 'Lost wallet near the bus stop', 'Brown leather.', 'community.lost'),
  f('clear', 'help', 'Volunteers for beach cleanup', 'Gloves are provided.', 'community.volunteer'),
  f('clear', 'health', 'Free eye camp', 'Clinic staff will be present.', 'health.general'),

  // Malayalam and mixed script
  f(
    'malayalam',
    'event',
    'കുട്ടികൾക്കുള്ള ചിത്രരചനാ ക്ലാസ്',
    'നിറങ്ങളും പേപ്പറും നൽകും.',
    'craft.art',
  ),
  f('malayalam', 'event', 'പുസ്തക കൈമാറ്റം ഞായറാഴ്ച', 'ഒരു പുസ്തകം കൊണ്ടുവരൂ.', 'books.exchange'),
  f('malayalam', 'event', 'സൗജന്യ യോഗ ക്ലാസ്', 'എല്ലാവർക്കും സ്വാഗതം.', 'movement.yoga'),
  f('malayalam', 'event', 'ഗാനമേള ഇന്ന് വൈകുന്നേരം', undefined, 'music.live'),
  f('malayalam', 'learn', 'തയ്യൽ പരിശീലനം', 'തുടക്കക്കാർക്ക്.', 'craft.sewing'),
  f('malayalam', 'food', 'വീട്ടിലുണ്ടാക്കിയ ബിരിയാണി', 'ഞായറാഴ്ച മാത്രം.', 'food.meal'),
  f('malayalam', 'space', 'വീട് വാടകയ്ക്ക്', 'രണ്ട് മുറികൾ.', 'space.property'),
  f('malayalam', 'event', 'റസിഡന്റ്സ് യോഗം നാളെ', 'എല്ലാവരും പങ്കെടുക്കുക.', 'community.meet'),
  f('malayalam', 'job', 'ഇലക്ട്രീഷ്യനെ ആവശ്യമുണ്ട്', 'പരിചയം വേണം.', 'work.trade'),
  f('malayalam', 'game', 'ക്രിക്കറ്റ് match ഞായറാഴ്ച', undefined, 'sport.cricket'),

  // Easy to get wrong
  f('ambiguous', 'event', 'Book a yoga class', 'First session this week.', 'movement.yoga'),
  f(
    'ambiguous',
    'event',
    'Evening get together',
    'Not a music event, just conversation.',
    'community.meet',
  ),
  f('ambiguous', 'event', 'Quiet dinner, no live music', 'Tables from 7 pm.', 'unknown'),
  f('ambiguous', 'event', 'Kids drawing class', 'Ages 6 to 10.', 'craft.art'),
  f('ambiguous', 'food', 'Home-baked bread every Saturday', 'Order by Thursday.', 'food.bakery'),
  f('ambiguous', 'job', 'Yoga teacher job vacancy', 'Part time.', 'movement.yoga'),
  f('ambiguous', 'service', 'Laptop repair at home', 'Same-day visit.', 'service.repair'),
  f('ambiguous', 'service', 'Car wash at your doorstep', undefined, 'auto.vehicle'),
  f('ambiguous', 'around', 'The party was cancelled', 'Sorry for the late notice.', 'unknown'),
  f('ambiguous', 'event', 'Music and pottery evening', 'Two activities, one ticket.', 'unknown'),
  f('ambiguous', 'around', 'Missing the old days', 'This street has changed so much.', 'unknown'),
  f('ambiguous', 'around', 'Dress code for the residents evening', 'Smart casual.', 'unknown'),
  f('ambiguous', 'around', 'House full at the theatre', 'Come early tomorrow.', 'unknown'),
  f('ambiguous', 'notice', 'Library closed on Monday', 'Opens again on Tuesday.', 'books.reading'),

  // Nothing specific to draw
  f('neutral', 'event', 'Annual Residents Evening', 'Doors open at six.', 'unknown'),
  f(
    'neutral',
    'around',
    'Something nice happened today',
    'A stranger returned my umbrella.',
    'unknown',
  ),
  f('neutral', 'hot-now', 'Big crowd near the junction', undefined, 'unknown'),
  f('neutral', 'poll', 'Which evening suits everyone?', undefined, 'unknown'),
  f('neutral', 'event', 'നാളെ വൈകുന്നേരം കാണാം', undefined, 'unknown'),
  f('neutral', 'around', '🎉🎉🎉', undefined, 'unknown'),
  f('neutral', 'available', 'Available this weekend', 'Message me for details.', 'unknown'),

  // Second batch: scored untouched for R2, a normal regression set since R2.1
  f('holdout', 'event', 'Watercolour basics on Saturday', 'Paper included.', 'craft.art'),
  f('holdout', 'fitness', 'Half marathon training group', 'Starts at 5.30 am.', 'sport.running'),
  f('holdout', 'shop', 'Handloom sarees direct from the weaver', undefined, 'shop.clothing'),
  f('holdout', 'job', 'Need a plumber today', 'Kitchen tap is leaking.', 'work.trade'),
  f('holdout', 'food', 'Custom birthday cakes', 'Order two days ahead.', 'food.cake'),
  f('holdout', 'learn', 'Guitar lessons at home', 'Beginners welcome.', 'music.live'),
  f('holdout', 'biz', 'Startup founders breakfast', 'Informal chat.', 'business.network'),
  f('holdout', 'travel', 'Munnar tour this weekend', 'Two seats left in the van.', 'travel.trip'),
  f('holdout', 'event', 'നൃത്ത ക്ലാസ് ആരംഭിക്കുന്നു', undefined, 'music.dance'),
  f('holdout', 'event', 'രക്തദാന ക്യാമ്പ്', undefined, 'community.volunteer'),
  f('holdout', 'around', 'He won the car race in the video game', undefined, 'unknown'),
  f('holdout', 'around', 'Tour of duty ends today', 'Thank you to our watchman.', 'unknown'),
  f('holdout', 'event', 'Film screening on the terrace', 'Bring a cushion.', 'culture.stage'),
  f('holdout', 'notice', 'Lift under maintenance', 'Please use the stairs.', 'unknown'),

  // Words that appear but are not the subject: idioms, places, bad news, two subjects at once
  f('trap', 'around', 'Guitar stolen from my car', undefined, 'unknown'),
  f('trap', 'around', 'In memory of our cricket coach', 'Prayer meeting on Sunday.', 'unknown'),
  f('trap', 'biz', 'Ceramic coating for bikes', undefined, 'unknown'),
  f('trap', 'around', 'That speech was music to my ears', undefined, 'unknown'),
  f('trap', 'around', 'Meet near the football ground', undefined, 'unknown'),
  f('trap', 'job', 'Property developer needs site staff', undefined, 'unknown'),
  f('trap', 'event', 'Football and cricket coaching', undefined, 'unknown'),
  f('trap', 'around', 'Children crossing, please slow down', undefined, 'unknown'),
  f('trap', 'around', 'സൈക്കിൾ മോഷണം പോയി', undefined, 'unknown'),
  f('trap', 'around', 'യാത്രയയപ്പ് സമ്മേളനം', undefined, 'unknown'),
  f('trap', 'around', 'വായനശാലയിൽ വൈഫൈ കിട്ടുന്നില്ല', undefined, 'unknown'),
  f('trap', 'around', 'ആശുപത്രി റോഡ് അടച്ചു', undefined, 'unknown'),
];
