// Shared, offline playtest pack. English glosses and exercises are original.
// Source: Open Scriptures Hebrew Bible Project (https://github.com/openscriptures/morphhb).
// WLC verse text is public domain; OSHB lemma/morphology data is CC BY 4.0
// (https://creativecommons.org/licenses/by/4.0/). Cantillation removed for this pack.
export const entries = [
  ['559', 'אָמַר', 'to say', 'ah-MAHR', 11],
  ['853', 'אֵת', 'marks a definite direct object', 'eht', 5],
  ['3117', 'יוֹם', 'day', 'yohm', 24],
  ['1961', 'הָיָה', 'to be, become, or happen', 'hah-YAH', 16],
  ['c', 'וְ־', 'and', 'veh-', 1],
  ['d', 'הַ־', 'the', 'hah-', 2],
  ['l', 'לְ־', 'to or for', 'leh-', 3],
  ['b', 'בְּ־', 'in, at, or with', 'beh-', 4],
  ['3068', 'יהוה', 'the divine name (YHWH)', 'Traditionally read as Adonai in many contexts.', 6],
  ['m', 'מִ־', 'from (attached prefix)', 'mee-', 7],
  ['5921 a', 'עַל', 'on, upon, or over', 'ahl', 8],
  ['413', 'אֶל', 'toward or to', 'ehl', 9],
  ['3605', 'כֹּל', 'all or every', 'kohl', 10],
  ['3808', 'לֹא', 'not', 'loh', 12],
  ['834 a', 'אֲשֶׁר', 'who, which, or that', 'ah-SHEHR', 13],
  ['1121 a', 'בֵּן', 'son', 'behn', 14],
  ['3588 a', 'כִּי', 'that, because, or for', 'kee', 15],
  ['k', 'כְּ־', 'like or as (attached prefix)', 'keh-', 17],
  ['6213 a', 'עָשָׂה', 'to do or make', 'ah-SAH', 18],
  ['430', 'אֱלֹהִים', 'God or gods, by context', 'eh-loh-HEEM', 19],
  ['935', 'בּוֹא', 'to come, go, or enter', 'boh', 20],
  ['4428', 'מֶלֶךְ', 'king', 'MEH-lehkh', 21],
  ['776', 'אֶרֶץ', 'land or earth', 'EH-rehts', 23],
  ['7200', 'רָאָה', 'to see', 'rah-AH', 33],
  ['216', 'אוֹר', 'light', 'ohr', 368], // Concrete anchor in Genesis 1, not a top-25 claim.
].map(([id, headword, gloss, reading, rank]) => ({ id, headword, gloss, reading, rank }));

export const opening = [
  {
    id: 'gen-1-3-said', lemma: '559', ref: 'Genesis 1:3', text: 'וַיֹּאמֶר אֱלֹהִים',
    question: 'What does the first word mean?', answer: 'And he said',
    distractors: ['And he saw', 'And he made', 'And he came'],
    hint: 'וַיֹּאמֶר (vah-YOH-mehr) comes from אָמַר, “to say.”',
    explanation: '“And God said.” The word you meet in the verse is וַיֹּאמֶר, a past narrative form of אָמַר.',
  },
  {
    id: 'gen-1-4-object', lemma: '853', ref: 'Genesis 1:4', text: 'וַיַּרְא אֱלֹהִים אֶת־הָאוֹר',
    question: 'What did God see?', answer: 'The light',
    distractors: ['The water', 'The land', 'The night'],
    hint: 'אֶת (eht) marks what was seen. The next word, הָאוֹר (hah-OHR), is “the light.”',
    explanation: '“And God saw the light.” אֶת marks the definite object; it is not an extra English word.',
  },
  {
    id: 'gen-1-5-day', lemma: '3117', ref: 'Genesis 1:5', text: 'וַיִּקְרָא אֱלֹהִים לָאוֹר יוֹם',
    question: 'What did God call the light?', answer: 'Day',
    distractors: ['Night', 'Land', 'Water'],
    hint: 'Read the last word (on the left): יוֹם, pronounced yohm.',
    explanation: '“And God called the light Day.” יוֹם is the name given to the light here.',
  },
  {
    id: 'gen-1-3-being', lemma: '1961', ref: 'Genesis 1:3', text: 'וַיְהִי אוֹר',
    question: 'What happens in this line?', answer: 'There was light',
    distractors: ['He saw the light', 'He named the light', 'There was no light'],
    hint: 'וַיְהִי (vah-yeh-HEE) comes from הָיָה, “to be.” אוֹר means “light.”',
    explanation: '“And there was light.” וַיְהִי can describe something coming to be in a story.',
  },
];

export const transfer = {
  id: 'gen-1-31-object', lemma: '853', ref: 'Genesis 1:31', text: 'וַיַּרְא אֱלֹהִים אֶת־כָּל־אֲשֶׁר עָשָׂה',
  question: 'Which portion tells you what God saw?', answer: 'כָּל־אֲשֶׁר עָשָׂה',
  distractors: ['וַיַּרְא', 'אֱלֹהִים', 'אֶת'],
  hint: 'Find אֶת. It marks the object, but the object is the phrase that comes after it.',
  explanation: '“And God saw all that he had made.” Here אֶת marks the whole phrase כָּל־אֲשֶׁר עָשָׂה.',
};
