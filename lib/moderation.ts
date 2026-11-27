// Write-in and custom prompt checks. These are deliberately simple and fast; the report
// button plus /admin is the backstop for anything that slips through.

export type CheckResult = { ok: true; text: string } | { ok: false; reason: string };

// Swearing: blocked in clean games, allowed in NSFG.
const PROFANITY = [
  'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'shitty', 'bullshit', 'bitch', 'bitches',
  'asshole', 'ass', 'dick', 'dicks', 'cock', 'pussy', 'cunt', 'twat', 'bastard', 'damn', 'goddamn',
  'piss', 'tits', 'titties', 'boobs', 'cum', 'jizz', 'slut', 'whore', 'hoe', 'wank', 'wanker',
  'blowjob', 'handjob', 'porn', 'dildo', 'horny', 'boner', 'prick', 'douche', 'douchebag', 'sex', 'sexy',
  'naked', 'nude', 'nudes', 'orgasm', 'penis', 'vagina', 'thot', 'milf',
];

// Slurs and hate terms: blocked in every mode. Kept short and stemmed; matching catches
// common suffixes and leetspeak.
const ALWAYS_BLOCKED = [
  'nigger', 'nigga', 'faggot', 'fag', 'retard', 'retarded', 'tranny', 'kike', 'spic', 'chink',
  'wetback', 'gook', 'dyke', 'raghead', 'towelhead', 'coon', 'beaner', 'shemale',
  'rape', 'rapist', 'pedo', 'pedophile', 'kys',
];

// Words that make a write-in about minors. Blocked in NSFG, where the context is sexual.
const MINOR_WORDS = ['child', 'children', 'kid', 'kids', 'minor', 'minors', 'teen', 'teens', 'teenager', 'underage', 'preteen', 'toddler', 'schoolgirl', 'schoolboy', 'baby'];

// Common first names. A write-in naming someone who isn't in this game is blocked, so the
// game can't be used to target people outside it. Names that are also everyday words
// (Will, Mark, Rose, Grace, Bill, Jack, Hope...) are left out to avoid false alarms.
const FIRST_NAMES = new Set(
  (
    'aaliyah aaron abby abigail adam adrian aiden aidan alana alex alexa alexander alexis alice alicia alison allison alyssa amanda amber amelia amy ana andrea andrew andy angela angelica anna annie anthony antonio ariana arianna ashley aubrey audrey austin ava avery bella ben benjamin bethany blake brad bradley brandon brendan brenda brian briana brittany brooke bryan caleb cameron camila carl carla carlos carmen caroline carter casey cassandra catherine chad charles charlie charlotte chelsea chloe chris christian christina christine christopher claire cody colin connor courtney craig crystal cynthia dakota dallas damian dan daniel danielle danny darius darren david deborah denise derek destiny devin diana diego dominic donna dylan edward elena eli elijah elizabeth ella ellie emily emma eric erica erik erin ethan evan evelyn faith gabriel gabriella gavin gina greg gregory hailey haley hannah harper hayden heather henry holly hunter ian isaac isabel isabella isaiah jacob jada jade jake jamal james jamie jared jasmine jason javier jayden jeff jeffrey jenna jennifer jenny jeremy jesse jessica jill jillian jim jimmy joanna joe joel john johnny jon jonathan jordan jose joseph josh joshua juan julia julian julie justin kaitlyn karen kate katelyn katherine kathleen kathryn katie kayla kaylee keith kelly kelsey kendall kenneth kevin kimberly kristen kyle laura lauren leah leo leslie liam lily linda lindsay lisa logan lucas lucy luis luke mackenzie madeline madison maria mariah marissa marcus margaret mason matthew megan melanie melissa mia michael michelle miguel mike mila molly monica morgan natalie nathan nathaniel nicholas nick nicole noah nolan olivia omar owen paige patricia patrick paul peyton rachel rebecca riley robert ryan sabrina samantha samuel sara sarah savannah scott sean sebastian seth shane shannon sophia sophie stephanie steven sydney taylor tiffany timothy tony travis trevor tyler valerie vanessa veronica victoria vincent wesley william wyatt xavier zachary zach zoe zoey'
  ).split(' '),
);

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i' };

function words(text: string) {
  return text.toLowerCase().split(/[^a-z0-9@$!']+/).filter(Boolean);
}

function normalizeWord(w: string) {
  return w
    .split('')
    .map((ch) => LEET[ch] ?? ch)
    .join('')
    .replace(/'s$/, '')
    .replace(/'/g, '')
    .replace(/(.)\1{2,}/g, '$1$1');
}

function hits(text: string, list: string[]) {
  const ws = words(text).map(normalizeWord);
  const squashed = text.toLowerCase().replace(/[^a-z]/g, '');
  return list.some(
    (bad) =>
      ws.some((w) => w === bad || w === bad + 's' || w === bad + 'es' || w === bad + 'ed' || w === bad + 'ing' || w === bad + 'er') ||
      // catch "f u c k" style spacing for longer words only, to avoid matching inside normal words
      (bad.length >= 5 && squashed.includes(bad) && text.replace(/[^a-z]/gi, '').length <= text.length - 2 && /(\b\w\b[\s.\-_*]+){3,}/i.test(text)),
  );
}

const PHONE = /(\+?\d[\s().-]*){7,}/;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|app|co|me|ly|gg|tv|xyz)\b)/i;
const HANDLE = /(^|\s)@[a-z0-9_.]{2,}/i;

export function checkWriteIn(raw: string, opts: { nsfg: boolean; playerNames: string[]; max: number }): CheckResult {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, reason: 'Write something first.' };
  if (text.length > opts.max) return { ok: false, reason: `Keep it to ${opts.max} characters.` };
  if (PHONE.test(text)) return { ok: false, reason: 'No phone numbers.' };
  if (EMAIL.test(text) || HANDLE.test(text)) return { ok: false, reason: 'No emails or handles.' };
  if (URL_RE.test(text)) return { ok: false, reason: 'No links.' };
  if (hits(text, ALWAYS_BLOCKED)) return { ok: false, reason: "That one's not allowed in any mode." };
  if (!opts.nsfg && hits(text, PROFANITY)) return { ok: false, reason: 'Clean mode. Save it for an NSFG game.' };
  if (opts.nsfg && hits(text, MINOR_WORDS)) return { ok: false, reason: "Leave kids out of NSFG cards." };

  const inGame = new Set(opts.playerNames.flatMap((n) => words(n)));
  const outsider = words(text).map(normalizeWord).find((w) => FIRST_NAMES.has(w) && !inGame.has(w));
  if (outsider) return { ok: false, reason: 'Keep names to people in this game.' };

  return { ok: true, text };
}

export function checkDisplayName(raw: string): CheckResult {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, reason: 'Pick a name.' };
  if (text.length > 20) return { ok: false, reason: 'Keep your name to 20 characters.' };
  if (PHONE.test(text) || EMAIL.test(text)) return { ok: false, reason: 'Just a name, no numbers or emails.' };
  if (hits(text, ALWAYS_BLOCKED) || hits(text, PROFANITY)) return { ok: false, reason: 'Pick a different name.' };
  return { ok: true, text };
}

export function checkGroupName(raw: string): CheckResult {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, reason: 'Name the group.' };
  if (text.length > 30) return { ok: false, reason: 'Keep it to 30 characters.' };
  if (PHONE.test(text) || EMAIL.test(text) || URL_RE.test(text)) return { ok: false, reason: 'Just a name, please.' };
  if (hits(text, ALWAYS_BLOCKED) || hits(text, PROFANITY)) return { ok: false, reason: 'Pick a different group name. It shows up in link previews.' };
  return { ok: true, text };
}
