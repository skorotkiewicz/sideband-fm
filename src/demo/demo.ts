import { createIdentity, publish, type Story, type FeedEvent } from '../core/protocol';
import { stations } from './stations';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';

// station, age in minutes, topic, reading budget, headline, standfirst, article
const articles: [number, number, Story['topic'], number, string, string, string][] = [
  [
    0,
    12,
    'Culture',
    2,
    'The quiet return of shortwave radio',
    'In a world of endless streams, a growing community is tuning back into the static.',
    `At 6:10 every evening, Nina takes a little silver receiver up to the roof. She clips a length of copper wire to the aerial, ties the far end to a washing line and listens for the sound of the sun going down.

As daylight fades, the lower layers of the ionosphere stop absorbing so much of the signal. A transmission that couldn’t make it across the street at noon can suddenly arrive from a continent away. First comes a whistle, then a few bars of music, then a voice reading the news in Portuguese.

Downstairs, the neighborhood radio club keeps a map on the wall. A pin goes in for every station a member can identify. The newest listeners bring phones, too, but mostly to record a few seconds of mystery audio for the others to puzzle out.

Try it tonight. Borrow a shortwave set, get away from the little power supplies that fill a house with noise, and turn the dial very slowly. Leave a pencil nearby. You’ll want to write down where you’ve been.`,
  ],
  [
    1,
    38,
    'Tech',
    3,
    'What we lost when the web got fast',
    'A love letter to personal homepages, webrings, and the joy of getting a little lost online.',
    `The page I remember most was entirely about a single bus stop. A stranger had photographed it in every season. At the bottom was a guestbook, a hit counter, and a tiny button marked “next.”

Next took me to an aquarium in Finland. That was how a webring worked: someone made a list of places worth visiting and every member gave up a little corner of their own page to send readers away.

Speed itself was never the enemy. Waiting four minutes for a photograph was only charming in retrospect. What I miss is that little exit door, made by hand and left open on purpose.

On my own site I’m trying a small experiment. Every month I pick a neighbor and put a link just below the masthead. No preview, no referral codes, no promise of relevance. Last month’s neighbor wrote back to ask if I knew anything about moths. I do now.`,
  ],
  [
    2,
    65,
    'Nature',
    2,
    'Listening to the forest floor',
    'Tiny microphones reveal a surprisingly busy world beneath our feet.',
    `Push a metal probe into a bed of leaf litter and listen through a contact microphone. For a moment there is a tremendous rustle as the ground settles. Then the smaller sounds come forward.

A soft series of clicks travels from one side of the headphones to the other. Something is chewing. Roots carry vibrations, so it’s almost impossible to say how close the performer is to the microphone.

In a patch of compacted soil on the other side of the trail, the same equipment picks up almost nothing. It’s a striking contrast, though a quiet recording alone can’t tell you the health of a place. Temperature, moisture and even the way the probe sits against a stone change the sound.

We marked both spots with a stick. Tomorrow, after the rain, we’ll come back for another listen.`,
  ],
  [
    3,
    104,
    'Design',
    2,
    'A field guide to accidental typography',
    'Finding a whole alphabet in shop windows, painted curbs and weathered signs.',
    `Take a walk with a single letter in mind. I started with R, which turns out to be one of the most opinionated letters in the street.

On the bakery sign it kicks a little leg out past the baseline. In the parking garage it stands stiffly upright, the bowl squared off by the width of a roller. Someone has repaired the R on the pharmacy with a strip of insulating tape.

Photograph a dozen examples, crop them to the same height and print the sheet. The differences that remain tell a story about tools. A brush likes a curve; a strip of tape prefers a sharp bend.`,
  ],
  [
    4,
    150,
    'Tech',
    1,
    'The spacecraft that sail on sunlight',
    'A thin sheet of reflective film, a little patience, and a push from the sun.',
    `Light has momentum. When sunlight bounces off a mirror, it gives that mirror a tiny push. Spread the mirror across a large enough area and build the rest of the spacecraft as lightly as possible, and you have an engine that needs no propellant.

The clever part is steering. Tilt the sail to change the direction of the reflected light. A little push along the orbit adds energy; a little push against it takes energy away. Keep it up for weeks and a barely measurable acceleration becomes a very different journey.`,
  ],
  [
    0,
    220,
    'Culture',
    2,
    'Postcards from the end of the dial',
    'The beautiful paper trail left by long-distance listeners.',
    `The card shows a lighthouse and a date in blue ink. On the reverse are four numbers: frequency, time, signal strength, and an identification code.

Radio listeners call these QSL cards. You send a station a report of what you heard, down to a line of dialogue or the title of a song. In return they confirm that the voice you caught really did come from them.

My favorite has a coffee stain and a note asking after the weather. It took six weeks to follow a signal that arrived in a fraction of a second.`,
  ],
  [
    1,
    300,
    'Design',
    1,
    'Sixteen pixels of personality',
    'How to design a face small enough to fit in a browser tab.',
    `Begin with the eyes. Two vertical strokes a little too close together look worried. Move them apart and the same face seems serenely distracted.

At this size, every change is an expression. I draw in black and white, at actual size, with a second copy blown up big enough to edit. If the little one makes me laugh, I stop.`,
  ],
  [
    2,
    480,
    'Nature',
    3,
    'A night walk with the moth counters',
    'What gathers around a white sheet after the last birds go quiet.',
    `By nine the sheet is covered with punctuation. Commas, dashes, two slender parentheses. A volunteer passes me a hand lens and the marks resolve into wings.

We work down the sheet in strips, calling out names and making a note of anything we can’t place. The recorder draws a little diagram of a pattern that looks like a map of an estuary.

At midnight the light goes off. The insects lift into the dark and the white sheet returns to being laundry.`,
  ],
  [
    3,
    635,
    'Design',
    2,
    'The ink between two colors',
    'A printer’s notebook on the happy accidents of overprinting.',
    `On the first pass we printed a yellow circle. On the second, a pink square, slightly off center. Between them a third shape appeared in a shade of orange we hadn’t bought.

That little overlap is a good reason to make a test sheet before drawing the final image. Put every ink over every other ink and label the order. The result is a palette that belongs to this paper, this day and this machine.`,
  ],
  [
    4,
    1420,
    'Nature',
    2,
    'How to catch a satellite at dusk',
    'A clear horizon and a few minutes between two kinds of daylight.',
    `The ground is in shadow, but a few hundred kilometers overhead the sun is still shining. This short interval makes a good theater for watching satellites.

Find a spot with a view of the sky and let your eyes adjust. Look for a steady point of light crossing the stars. If it fades away before reaching the horizon, you may just have watched it enter Earth’s shadow.`,
  ],
  [
    5,
    58,
    'Culture',
    2,
    'The hidden track on side two',
    'A record shop owner shares a ritual for finding a new favorite.',
    `Every Friday Jo picks a record from the back of the shop and starts with the last track. It’s often the place a band has left something strange: a field recording, a demo, an instrument nobody quite knows how to play.

This week it was a minute of chairs scraping across a studio floor, then an unaccompanied voice singing a tune we both knew but couldn’t name.`,
  ],
  [
    6,
    105,
    'Culture',
    1,
    'The last train home',
    'A pocket atlas of a city in the hour before midnight.',
    `At the first stop the carriage fills with aprons and white sneakers from the restaurants. At the second, someone boards with a cello and gives it the window seat.

I draw each station as a little square of light. By the time we reach the river there are eight squares and a long black line where the bridge should be.`,
  ],
];

// Development publishers only. Keep keys out of the web root and stable across restarts.
mkdirSync('.cache', { recursive: true });
const file = '.cache/demo-keys.json';
if (!existsSync(file))
  writeFileSync(
    file,
    JSON.stringify({
      start: Date.now(),
      secrets: stations.map(() => randomBytes(32).toString('hex')),
    }),
    { mode: 0o600, flag: 'wx' },
  );
const keys = JSON.parse(readFileSync(file, 'utf8'));
export const feeds = stations.map((_, station) => {
  const key = createIdentity(Buffer.from(keys.secrets[station], 'hex'));
  const log: FeedEvent[] = [];
  articles.forEach(([source, age, topic, minutes, title, summary, body], art) => {
    if (station !== source) return;
    const time = keys.start - age * 60_000;
    const story = { title, summary, body, art, minutes, topic, clue: [0, 2, 4].includes(art) };
    if (art === 1) {
      log.push(
        publish(
          key,
          log.at(-1),
          { type: 'post', story: { ...story, title: 'The web before broadband' } },
          time,
        ),
      );
      log.push(publish(key, log.at(-1), { type: 'amend', target: log.length, story }, time + 60_000));
    } else log.push(publish(key, log.at(-1), { type: 'post', story }, time));
  });
  return { key, log };
});
