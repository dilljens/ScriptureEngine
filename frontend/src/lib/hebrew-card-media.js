// Editorial cues illustrate one sense or construction, never the full definition.
// Require the gloss for lexical cues: unpointed Hebrew can have unrelated senses.
const wordCues = [
  ['אמר', /\bsay\b/i, 'speak', 'A speaker passes a message to a listener.'],
  ['כתב', /\b(writ\w*|wrote)\b/i, 'write', 'A hand writes lines on a scroll.'],
  ['שמע', /\b(hear|listen)\b/i, 'hear', 'Sound travels from a speaker to a listener.'],
  ['ראה', /\b(see|perceive)\b/i, 'see', 'A person looks at an object.'],
  ['נתן', /\bgive\b/i, 'give', 'An object moves from the giver to the recipient.'],
  ['לקח', /\btake\b/i, 'take', 'A person takes an object from its place.'],
  ['הלך', /\b(walk|go)\b/i, 'walk', 'Footsteps mark movement along a path.'],
  ['בוא', /\b(come|go|bring)\b/i, 'into', 'In this sense, someone goes through an entrance.'],
  ['יצא', /\b(go out|come forth)\b/i, 'out', 'Someone goes out through an opening.'],
  ['שוב', /\breturn\b/i, 'return', 'The path curves back to its starting point.'],
  ['עלה', /\b(go up|ascend)\b/i, 'up', 'The path rises from a lower to a higher place.'],
  ['ירד', /\b(go down|descend)\b/i, 'down', 'The path descends from a higher to a lower place.'],
  ['שמר', /\b(guard|keep)\b/i, 'guard', 'A person stands watch beside an entrance.'],
  ['שלח', /\bsend\b/i, 'send', 'A sender dispatches a message.'],
  ['קרא', /\b(call|proclaim)\b/i, 'speak', 'A person calls out to someone else.'],
  ['ישב', /\b(sit|dwell)\b/i, 'sit', 'A person sits on a low bench.'],
  ['קום', /\b(rise|arise|stand)\b/i, 'rise', 'A seated figure rises to stand.'],
  ['מלך', /\breign\b/i, 'coronation', 'A crown is placed on a new ruler — he becomes king.'],
  ['מלך', /\bking\b/i, 'crown', 'A crowned figure on a throne — a king rules over people.'],
  ['המליך', /made king/i, 'coronation', 'A ruler sets a crown on another — he made him king.'],
  ['מלכה', /\bqueen\b/i, 'crown', 'A crowned ruler — a queen reigns as a king does.'],
  ['מלכות', /kingdom/i, 'kingdom', 'Walls, a gate, and a banner mark the land a monarch rules.'],
  ['אכל', /\beat\b/i, 'eat', 'A person brings food to their mouth.'],
  ['את', /direct object/i, 'object', 'The marker points to what receives the action; it usually has no separate English word.'],
  ['על', /\b(on|over|upon)\b/i, 'over', 'An object rests on top of a surface.'],
  ['אל', /\b(toward|unto)\b/i, 'toward', 'The arrow points toward a destination.'],
  ['מן', /\bfrom\b/i, 'from', 'The arrow starts at the source and goes away from it.'],
  ['עם', /\bwith\b/i, 'with', 'Two people are together.'],
  ['תחת', /\b(under|beneath)\b/i, 'under', 'An object is below a surface.'],
  ['לפני', /\b(before|in front)\b/i, 'before', 'The highlighted event comes before the reference event.'],
  ['אחרי', /\b(after|behind)\b/i, 'after', 'The highlighted event comes after the reference event.'],
  ['לא', /\b(not|no)\b/i, 'not', 'The cross cancels the pictured action.'],
  ['אין', /\b(not|nothing)\b/i, 'empty', 'The space is empty: there is nothing there.'],
  ['כל', /\b(all|every|whole)\b/i, 'all', 'The outline includes every member of the group.'],
  ['אם', /\bif\b/i, 'if', 'A condition leads down one branch or the other.'],
  ['כי', /\bbecause\b/i, 'cause', 'In this sense, one event gives the reason for another.'],
  ['יען', /\bbecause\b/i, 'cause', 'The highlighted event gives the reason for what follows.'],
  ['כן', /\btherefore\b/i, 'after', 'The highlight shows the result that follows from what came before.'],
  ['או', /^or$/i, 'or', 'Two alternatives branch from the same choice.'],
  ['אז', /\bthen\b/i, 'after', 'The highlight marks the event at that point in the sequence.'],
  ['אשר', /\b(who|which|that)\b/i, 'relative', 'The second part adds information about a person or thing already mentioned.'],
  ['די', /\bthat, which\b/i, 'relative', 'This Aramaic word can introduce information about something already mentioned.'],
  ['בל', /\bnot\b/i, 'not', 'The cross negates the pictured action.'],
  ['מאת', /\bfrom\b/i, 'from', 'The arrow points away from the person or source.'],
  ['ובכל', /\bevery\b/i, 'all', 'The outline includes every member of the group.'],
  ['ולכל', /\bevery\b/i, 'all', 'The outline includes every member of the group.'],
  ['אני', /first person/i, 'i', 'The highlighted figure points to themself: the speaker.'],
  ['אנכי', /first person/i, 'i', 'The highlighted figure is the one speaking: “I.”'],
  ['אנחנו', /^we$/i, 'we', 'The highlighted group includes the speaker.'],
  ['אתה', /\byou\b/i, 'you', 'The speaker addresses the highlighted person.'],
  ['אתם', /\byou\b/i, 'you-plural', 'The speaker addresses the highlighted group.'],
  ['הם', /\bthey\b/i, 'they', 'The highlighted group is being talked about, not addressed.'],
  ['זה', /\bthis\b/i, 'near', 'The speaker points out an object close by.'],
  ['זאת', /\bthis\b/i, 'near', 'The speaker points out an object close by. This form is feminine singular.'],
  ['שם', /^there$/i, 'far', 'The speaker points toward a place farther away.'],
  ['מי', /^who\?/i, 'who', 'The question asks which person belongs in the empty place.'],
  ['מה', /^what\?/i, 'what', 'The question asks for the missing thing or information.'],
  ['מדוע', /^why\?/i, 'why', 'The question asks for the cause that led to the event.'],
  ['אב', /\bfather\b/i, 'family', 'A father — an adult man in a family.'],
  ['אם', /\b(mother|matriarch)\b/i, 'family', 'A mother — an adult woman in a family.'],
  ['בן', /\bson\b/i, 'family', 'A son — a male child in a family.'],
  ['בת', /\bdaughter\b/i, 'family', 'A daughter — a female child in a family.'],
  ['אח', /\bbrother\b/i, 'family', 'A brother — a male sibling in a family.'],
  ['אחות', /\bsister\b/i, 'family', 'A sister — a female sibling in a family.'],
  ['איש', /\b(man|husband)\b/i, 'person', 'A man / husband — an adult male person.'],
  ['אשה', /\b(woman|wife)\b/i, 'family', 'A woman / wife — an adult female person.'],
  ['אדם', /\b(man|humanity)\b/i, 'person', 'A human being — man / humanity.'],
  ['עם', /\b(people|nation)\b/i, 'group', 'A people — a group bound together as a nation.'],
  ['גוי', /\b(nation|people|gentiles)\b/i, 'group', 'A nation / people — a group of peoples.'],
  ['קהל', /\b(congregation|assembly)\b/i, 'group', 'A congregation — an assembled group.'],
  ['עדה', /\b(congregation|assembly)\b/i, 'group', 'A congregation — an assembled community.'],
  ['עיר', /\b(city|cities)\b/i, 'city', 'A city — a built-up place where people live together.'],
  ['העיר', /\b(city|cities)\b/i, 'city', 'The city — a built-up place where people live together.'],
  ['ירושלים', /\bjerusalem\b/i, 'city', 'Jerusalem — the city named in Scripture.'],
  ['דרך', /\b(way|road|path)\b/i, 'road', 'A way / road — the path someone travels.'],
  ['יד', /\b(hand|power)\b/i, 'hand', 'A hand — the body part, and by extension power or agency.'],
  ['עין', /\beye\b/i, 'eye', 'An eye — the body part for seeing; also a spring of water.'],
  ['פה', /\bmouth\b/i, 'mouth', 'A mouth — the body part for speaking and eating.'],
  ['שפה', /\b(lip|language|edge|shore)\b/i, 'mouth', 'Lips — speech or language; also the edge or shore of something.'],
  ['קול', /\b(voice|sound)\b/i, 'speak', 'A voice — sound that is heard.'],
  ['כסף', /\b(silver|money)\b/i, 'treasure', 'Silver — a precious metal used as money.'],
  ['חרב', /\bsword\b/i, 'sword', 'A sword — a bladed weapon.'],
  ['חרבך', /\bsword\b/i, 'sword', 'A sword — a bladed weapon.'],
  ['מזבח', /\baltar\b/i, 'altar', 'An altar — a raised place for offering sacrifice.'],
  ['עץ', /\b(tree|wood)\b/i, 'tree', 'A tree — living wood; also wood or a wooden object.'],
  ['ים', /\b(sea|west)\b/i, 'water', 'The sea — the great body of water; west in orientation.'],
  ['ארץ', /\b(earth|land)\b/i, 'earth', 'The earth / land — the ground and the land God gives.'],
  ['יום', /\b(day|days)\b/i, 'sun', 'A day — the daylight period marked by the sun.'],
  ['אחד', /\bone\b/i, 'number:1', 'One — the first cardinal number.'],
  ['שנים', /\btwo\b/i, 'number:2', 'Two — the second cardinal number.'],
  ['שני', /\btwo\b/i, 'number:2', 'Two — the second cardinal number.'],
  ['שלש', /\bthree\b/i, 'number:3', 'Three — the third cardinal number.'],
  ['שלוש', /\bthree\b/i, 'number:3', 'Three — the third cardinal number.'],
  ['ארבע', /\bfour\b/i, 'number:4', 'Four — the fourth cardinal number.'],
  ['שבע', /\bseven\b/i, 'number:7', 'Seven — the seventh cardinal number.'],
  ['עשר', /\bten\b/i, 'number:10', 'Ten — the tenth cardinal number.'],
  ['עשרה', /\bten\b/i, 'number:10', 'Ten — the tenth cardinal number.'],
  ['עשרים', /\btwenty\b/i, 'number:20', 'Twenty — a cardinal number.'],
  ['שלשים', /\bthirty\b/i, 'number:30', 'Thirty — a cardinal number.'],
]

const grammarExamples = {
  qal_perfect: ['כָּתַב', 'he wrote', 'כָּתְבָה', 'she wrote', 'The suffix marks the subject; both forms use the same root.'],
  qal_imperfect: ['יִכְתֹּב', 'he will write', 'תִּכְתֹּב', 'she will write', 'In this example the prefix changes with the subject. Context determines the time reference.'],
  qal_imperative: ['שָׁמַע', 'he heard', 'שְׁמַע', 'listen!', 'An imperative addresses the hearer directly.'],
  qal_participle: ['כָּתַב', 'he wrote', 'כֹּתֵב', 'writing / one who writes', 'A participle can describe an activity or the person doing it.'],
  qal_infinitive: ['כָּתַב', 'he wrote', 'לִכְתֹּב', 'to write', 'This infinitive does not identify who does the action.'],
  hiphil: ['יָצָא', 'he went out', 'הוֹצִיא', 'he brought out', 'In this pair the Hiphil adds a causer.'],
  hophal: ['הוֹצִיא', 'he brought out', 'הוּצָא', 'he was brought out', 'The Hophal example focuses on the one brought out.'],
  niphal: ['כָּתַב', 'he wrote', 'נִכְתַּב', 'it was written', 'This Niphal example presents the event as passive.'],
  piel: ['לָמַד', 'he learned', 'לִמֵּד', 'he taught', 'Compare the meanings of this root in Qal and Piel.'],
  pual: ['לִמֵּד', 'he taught', 'לֻמַּד', 'he was taught', 'This Pual example is the passive counterpart of Piel.'],
  hithpael: ['קָדַשׁ', 'he was holy', 'הִתְקַדֵּשׁ', 'he consecrated himself', 'In this example the action turns back on the subject.'],
  wayyiqtol_recognition: ['וַיֹּאמֶר', 'and he said', 'וַיֵּלֶךְ', 'and he went', 'These forms can carry a sequence of events forward in a story.'],
  noun_number: ['מֶלֶךְ', 'king', 'מְלָכִים', 'kings', 'The ending marks plural in this pair.'],
  noun_state: ['מֶלֶךְ', 'a king', 'מֶלֶךְ יִשְׂרָאֵל', 'king of Israel', 'The first noun can be linked to another even without changing its spelling.'],
  noun_gender: ['יָד גְּדוֹלָה', 'a large hand', 'בַּיִת גָּדוֹל', 'a large house', 'The adjective agrees in gender with the noun.'],
  binyan_intro: ['לָמַד', 'he learned · Qal', 'לִמֵּד', 'he taught · Piel', 'Different stems of the same root can have different meanings.'],
  weak_double: ['ס־ב־ב', 'root with two matching final consonants', 'סָבַב', 'he turned', 'The last two consonants belong to the same root, even in forms that merge them.'],
  weak_doubly: ['בָּא', 'he came', 'יָבוֹא', 'he will come', 'Both forms belong to ב־ו־א; compare the middle vowel letter and final Aleph.'],
  weak_final_aleph: ['מָצָא', 'he found', 'יִמְצָא', 'he will find', 'Final Aleph is still written in both forms.'],
  weak_guttural: ['עָמַד', 'he stood', 'יַעֲמֹד', 'he will stand', 'The initial guttural helps explain the vowels in the prefixed form.'],
  weak_he: ['בָּנָה', 'he built', 'יִבְנֶה', 'he will build', 'Compare the ending of these two forms of ב־נ־ה.'],
  weak_hollow: ['קָם', 'he arose', 'יָקוּם', 'he will arise', 'The middle ו of the root is visible in the second form.'],
  weak_initial_aleph: ['אָמַר', 'he said', 'יֹאמַר', 'he will say', 'The vowels change, but Aleph remains in the written root.'],
  weak_initial_yod: ['יָדַע', 'he knew', 'הוֹדִיעַ', 'he made known', 'The initial י of the root is not visible in this Hiphil form.'],
  weak_nun: ['נָתַן', 'he gave', 'יִתֵּן', 'he will give', 'The first נ assimilates to ת in the prefixed form.'],
  noun_pattern_qatl: ['מ־ל־ך', 'root', 'מֶלֶךְ', 'king', 'A segolate noun commonly explained from an earlier qatl-type form.'],
  noun_pattern_qitl: ['ס־פ־ר', 'root', 'סֵפֶר', 'book', 'A segolate noun commonly explained from an earlier qitl-type form.'],
  noun_pattern_qutl: ['ק־ד־שׁ', 'root', 'קֹדֶשׁ', 'holiness', 'A segolate noun commonly explained from an earlier qutl-type form.'],
  prefix_bet: ['בַּיִת', 'house', 'בְּבַיִת', 'in a house', 'Here the first ב is a prefix; the second belongs to the word.'],
  prefix_he: ['מֶלֶךְ', 'a king', 'הַמֶּלֶךְ', 'the king', 'The definite article is attached to the front.'],
  prefix_kaf: ['מֶלֶךְ', 'king', 'כְּמֶלֶךְ', 'like a king', 'The attached כ can introduce a comparison.'],
  prefix_lamed: ['מֶלֶךְ', 'king', 'לְמֶלֶךְ', 'to a king', 'The attached ל links the action to a recipient or destination here.'],
  prefix_mem: ['מֶלֶךְ', 'king', 'מִמֶּלֶךְ', 'from a king', 'The prefixed מ marks a source here; compare independent מִן.'],
  prefix_shin: ['בָּא', 'he came', 'שֶׁבָּא', 'who came', 'The attached שֶׁ can introduce a relative clause.'],
  prefix_vav: ['מֶלֶךְ', 'a king', 'וּמֶלֶךְ', 'and a king', 'The conjunction attaches to the word; its vowel depends on what follows.'],
  root_concept: ['כ־ת־ב', 'root', 'מִכְתָּב', 'letter', 'The root consonants recur in different words and forms.'],
  root_extraction: ['מִכְתָּב', 'letter', 'כ־ת־ב', 'root associated with writing', 'Compare related forms such as כָּתַב before identifying מ as part of a pattern rather than the root.'],
  suffix_plural_f: ['מַלְכָּה', 'queen', 'מְלָכוֹת', 'queens', 'The ending ־וֹת is plural in this pair.'],
  suffix_plural_m: ['סוּס', 'horse', 'סוּסִים', 'horses', 'The ending ־ִים is plural in this pair.'],
  suffix_pron_1p: ['סוּס', 'horse', 'סוּסֵנוּ', 'our horse', 'The suffix links the horse to the group that includes the speaker.'],
  suffix_pron_1s: ['סוּס', 'horse', 'סוּסִי', 'my horse', 'Here the suffix refers back to the speaker.'],
  suffix_pron_2ms: ['סוּס', 'horse', 'סוּסְךָ', 'your horse', 'This suffix addresses one masculine singular listener.'],
  suffix_pron_3ms: ['סוּס', 'horse', 'סוּסוֹ', 'his horse', 'This suffix refers to a masculine singular third person.'],
  preposition_independent: ['עַל הַבַּיִת', 'on the house', 'תַּחַת הַבַּיִת', 'under the house', 'The separate preposition changes the spatial relationship.'],
  demonstratives: ['זֶה', 'this (near)', 'הַהוּא', 'that (far)', 'Proximity decides the form: near things take זֶה, distant things הַהוּא.'],
  definite_article: ['מֶלֶךְ', 'a king', 'הַמֶּלֶךְ', 'the king', 'The prefixed הַ makes the noun definite.'],
  begadkefat: ['בָּרָא', 'he created (Bet with dagesh: b)', 'אֶבֶן', 'stone (Bet without dagesh: v)', 'Dagesh makes the six begadkefat letters hard; without it they become fricative: ב→ב (b→v), כ→כ (k→kh), פ→פ (p→f).'],
  dagesh_types: ['בְּרֵאשִׁית', 'in the beginning — dagesh lene in בּ', 'הַשָּׁמַיִם', 'the heavens — dagesh forte doubles the ש', 'The same dot has different jobs: lene marks a stop, forte marks historical doubling.'],
  independent_prepositions: ['אֶל הָאָרֶץ', 'to the land (direction)', 'עַל פְּנֵי הַמָּיִם', 'over the face of the waters (position)', 'Independent prepositions are separate words; they add direction or position.'],
  adjective_agreement: ['הָאִישׁ הַטּוֹב', 'the good man', 'הָאִישׁ טוֹב', 'the man is good', 'Attributive adjectives agree with the noun in gender, number, and definiteness; predicate adjectives do not take the article.'],
  construct_chain: ['בֵּית הַמִּקְדָּשׁ', 'house of the sanctuary', 'בָּתֵּי הַמֶּלֶךְ', 'houses of the king', 'A construct chain links nouns as “X of Y”; only the final noun can take the definite article.'],
  interrogatives: ['הָאִישׁ', 'the man', 'הֲאִישׁ', 'the man? (question)', 'The interrogative הֲ turns a sentence into a yes/no question; question words ask who, what, why, where.'],
  nominal_clauses: ['זֶה סֵפֶר', 'this is a book', 'אֲנִי יְהוָה', 'I am YHWH', 'Present-tense Hebrew often links subject and predicate without a verb “to be.”'],
  prepositions_with_suffixes: ['לִי', 'to me', 'לָהֶם', 'to them', 'Prepositions fuse with pronoun suffixes into single words.'],
  pronominal_suffixes_nouns: ['דְּבָרוֹ', 'his word', 'סוּסֵינוּ', 'our horses', 'Possessive pronouns attach directly to the noun as suffixes.'],
  commands_jussive: ['קְטֹל', 'kill! (imperative)', 'יִקְטֹל', 'let him kill / may he kill (jussive)', 'Person and form signal command: imperative for direct address, jussive for third person.'],
  infinitive_absolute: ['מוֹת תָּמוּת', 'you shall surely die', 'שָׁמוֹר תִּשְׁמְרוּן', 'you shall surely keep', 'An infinitive absolute before a finite verb of the same root intensifies the action.'],
  infinitive_construct: ['לִשְׁמֹר', 'to keep', 'בְּבוֹא הַמֶּלֶךְ', 'when the king comes', 'The infinitive construct is a verbal noun, often joined to a preposition.'],
  numeral_agreement: ['שְׁלֹשָׁה בָנִים', 'three sons', 'שָׁלֹשׁ בָּנוֹת', 'three daughters', 'Numbers 3–10 take a form that looks opposite to the noun’s gender ending.'],
  object_suffixes_verbs: ['שְׁמָרַנִי', 'he kept me', 'וַיִּקְטְלֵהוּ', 'and he killed him', 'Object pronouns attach to the verb; the verb stem often changes before the suffix.'],
  cognate_accusative: ['חָלַם חֲלוֹם', 'he dreamed a dream', 'יָרֵא יִרְאָה', 'he feared a fear', 'A verb may be followed by a noun from the same root to intensify the action.'],
  emphatic_structures: ['וַיִּקְרָא אֱלֹהִים לָאוֹר יוֹם', 'God called the light day', 'לָאוֹר קָרָא אֱלֹהִים יוֹם', 'THE LIGHT God called day', 'Moving a word to the front marks it as the focus or contrast.'],
  vav_consecutive: ['וַיֹּאמֶר', 'and he said (wayyiqtol)', 'וְאָהַבְתָּ', 'and you shall love (weqatal)', 'Waw-prefixed verb forms advance narrative or continue instruction; context guides the reading.'],
  weqatal_discourse: ['וְאָהַבְתָּ אֵת יְהוָה', 'and you shall love YHWH', 'שָׁמוֹר תִּשְׁמְרוּן', 'you shall surely keep', 'Weqatal often continues instructions or projected sequences.'],
  word_order: ['וַיֹּאמֶר אֱלֹהִים יְהִי אוֹר', 'Verb–Subject order: God said…', 'לָאוֹר קָרָא אֱלֹהִים יוֹם', 'Fronted object: THE LIGHT God called…', 'Narrative usually puts the verb first, but fronting highlights a word.'],
  syllable_basics: ['מָה', 'open syllable CV (mah)', 'דָּבָר', 'first syllable CVC (da-VAR)', 'Every syllable begins with a consonant; CV is open, CVC is closed.'],
  syllable_open: ['מָה', 'CV — open syllable', 'שָׁלוֹם', 'CV–CVC — compare the open first syllable', 'An open syllable ends in a vowel, leaving the next consonant for the next syllable.'],
  syllable_closed: ['דָּבָר', 'CVC–CVC (da-VAR)', 'מָה', 'CV — open syllable', 'A closed syllable ends in a consonant; its weight affects accent and vowel changes.'],
  syllable_division: ['בְּרֵאשִׁית', 'be-re-SHIT — three syllables', 'שָׁלוֹם', 'sha-LOME — two syllables', 'Divide between consonants, keeping one consonant with the following vowel.'],
  syllable_stress: ['שָׁלוֹם', 'sha-LOME — stress on the final syllable', 'בָּנוּ', 'ba-NU — final stress', 'Hebrew stress is usually final or penultimate; accents mark it in the text.'],
  noun_gender: ['מֶלֶךְ', 'king — masculine', 'מַלְכָּה', 'queen — feminine', 'Noun gender is lexical; adjectives and pronouns agree with it.'],
  primer_sound_system: ['א', 'alef — silent seat for a vowel', 'שָׁלוֹם', 'shalom — hear the sounds together', 'Learn the letters and their sounds before memorizing whole words.'],
  transliteration_guide: ['שָׁלוֹם', 'shah-LOME — capitals mark stress', 'בְּרֵאשִׁית', 'beh-reh-SHEET — hyphens split syllables', 'The respelling uses CAPITALS for the stressed syllable.'],
}

export function imageHeadword(word) {
  return typeof word === 'string' ? word.trim().normalize('NFC').replace(/[\u0591-\u05C7]/gu, c => /\p{M}/u.test(c) ? '' : c) : ''
}

// Lessons with no usable headword (whole phrases, bare grammar topics) map by
// node ID to an existing scene. Same honesty rule as cues: the caption names
// the construction, never the full answer. Praise phrases with nothing
// picturable (blessed_be, glory_to_god) stay intentionally visual-free.
const nodeScenes = {
  phrase_hear_o_israel: ['hear', 'One voice speaks, a people listens: hear, O Israel.'],
  phrase_fear_not: ['not', 'אַל cancels the verb that follows — do not be afraid.'],
  phrase_behold_i_am: ['near', 'The speaker presents himself, close at hand: here I am.'],
  phrase_thus_says: ['speak', 'A messenger speaks the words of another: thus says YHWH.'],
  phrase_word_of_lord: ['writing', 'The spoken word kept as a scroll: the word of YHWH.'],
  phrase_in_that_day: ['far', 'The speaker points to a distant time: in that day.'],
  direct_object_marker: ['object', 'אֵת points to what receives the action; usually no separate English word.'],
  direct_object: ['object', 'אֵת points to the definite direct object; usually no separate English word.'],
  relative_clause: ['relative', 'The second part adds information about a person or thing already mentioned.'],
  waw_relative: ['relative', 'אֲשֶׁר opens the clause; a pronoun later resumes the same person or thing.'],
  conditional_sentences: ['if', 'אִם sets a condition with two branches: if… then….'],
}

export function getHebrewVisual({ word, gloss, nodeId, root, derivedWords } = {}) {
  if (root && Array.isArray(derivedWords)) {
    const forms = derivedWords.filter(form => form?.word && form?.gloss).slice(0, 4)
    if (forms.length > 0) return { kind: 'root', root, forms }
  }
  if (Object.hasOwn(grammarExamples, nodeId)) {
    return { kind: 'comparison', example: grammarExamples[nodeId] }
  }
  if (Object.hasOwn(nodeScenes, nodeId)) {
    const [scene, caption] = nodeScenes[nodeId]
    return { kind: 'scene', scene, caption }
  }
  const cue = wordCues.find(([w, sense]) => w === imageHeadword(word) && sense.test(gloss || ''))
  return cue ? { kind: 'scene', scene: cue[2], caption: cue[3] } : null
}

// Curated picture allowlist. A 2026-12-19 review of all 454 auto-matched
// Wikimedia/Openverse files found most did not depict the Hebrew gloss
// (Abraham Lincoln for Abraham, "Give me liberty" for נתן, a Build-engine logo
// for בנה). Only pictures reviewed against the sense on the card are shown to
// learners; the local audit page still displays unverified candidates for review.
const reviewedCatalogPictures = [
  ['אש', /\b(fire|flame)\b/i],
  ['אהל', /\btabernacle\b/i],
  ['משכן', /\btabernacle\b/i],
  ['צאן', /\b(sheep|flock|goats?)\b/i],
  ['פרי', /\bfruit\b/i],
  ['יין', /\bwine\b/i],
  ['חמרו', /\b(ass|donkey)\b/i],
  ['בית', /\b(house|household)\b/i],
  ['מצרים', /\begypt\b/i],
  ['מים', /\bwater\b/i],
  ['לחם', /\bbread\b/i],
  ['זהב', /\bgold\b/i],
  ['בבל', /\bbabylon\b/i],
  ['פרעה', /\bpharaoh\b/i],
  ['הר', /\b(mountain|hill)\b/i],
  ['חמש', /\bfive\b/i],
  ['במדבר', /\bwilderness\b/i],
  ['גבול', /\b(border|boundary|territory)\b/i],
  ['שער', /\b(gate|door|entrance)\b/i],
  ['אבן', /\bstone\b/i],
  ['שכב', /\b(lie down|sleep)\b/i],
  ['לילה', /\bnight\b/i],
  ['שמש', /\b(sun|day)\b/i],
  ['לשון', /\b(tongue|language)\b/i],
  ['חלון', /\bwindow\b/i],
  ['נחשת', /\b(bronze|copper|brass)\b/i],
  ['סוס', /\b(horse|horses|neighings?)\b/i],
  ['כבש', /\blamb\b/i],
  ['עצם', /\bbones?\b/i],
  ['חית', /\b(wild animal|beast)\b/i],
  ['כרם', /\bvineyard\b/i],
  ['לב', /\bheart\b/i],
  ['לבב', /\bheart\b/i],
  ['לרב', /\b(multitude|abundance)\b/i],
  ['המון', /\b(multitude|tumult|crowd)\b/i],
]

export function isReviewedCatalogImage(word, gloss = '') {
  const plain = imageHeadword(word)
  if (!plain) return false
  return reviewedCatalogPictures.some(([headword, sense]) => headword === plain && sense.test(gloss || ''))
}

// Share in-flight requests and known hits/misses between the review queue and
// answer component. Network/5xx failures are not cached, so a later card can retry.
const images = new Map()
export function fetchHebrewCardImage(word) {
  const key = word?.trim().normalize('NFC')
  if (!key || !/[\u05D0-\u05EA]/.test(key)) return Promise.resolve(null)
  if (images.has(key)) return images.get(key)
  const request = fetch(`/api/v1/hebrew/image/${encodeURIComponent(key)}`)
    .then(async response => {
      if (response.status === 404) return null
      if (!response.ok) throw new Error('Image lookup failed')
      const result = await response.json()
      return result.ok && result.data?.image_url ? result.data : null
    }).catch(() => {
      images.delete(key)
      return null
    })
  if (images.size >= 512) images.delete(images.keys().next().value)
  images.set(key, request)
  return request
}

export async function findHebrewCardImage(word, lookup = fetchHebrewCardImage) {
  const input = word?.trim()
  if (!input) return null
  const exact = await lookup(input)
  if (exact) return exact
  const plain = imageHeadword(input)
  return plain && plain !== input ? lookup(plain) : null
}

export function toAnkiCards(cards) {
  return cards.map(card => {
    const data = card.data ?? card
    return { node_id: data.node_id ?? '', hebrew: data.hebrew, gloss: data.gloss || data.definition?.split(' — ').at(-1) || '',
      transliteration: data.transliteration ?? '', modes: card.modes }
  }).filter(card => card.hebrew)
}
