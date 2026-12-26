// The words customers use, grouped by meaning. nlu.ts decides what they add up to.
const r = String.raw;

// Latin words are matched whole. \b does not work around Devanagari or Tamil, so
// words in those scripts are matched wherever they appear.
function phrases(latin: string[], indic: string[] = [], flags = 'i'): RegExp {
  return new RegExp([r`\b(?:${latin.join('|')})\b`, ...indic].join('|'), flags);
}

// A message that opens with one of these words.
function opening(latin: string[], indic: string[]): RegExp {
  return new RegExp(r`^\s*(?:${[...latin, ...indic].join('|')})(?![A-Za-z])`, 'i');
}

const NOT = r`(?:do ?n'?t|do not|did ?n'?t|did not|never)`;
const NAHI = r`na(?:hi|hin|i)`;
const CHAHIYE = r`cha+h?i?ye`;
const TEXTS = r`(?:messages?|msgs?|texts?|sms)`;

// ---------------------------------------------------------------- safety

export const OPT_OUT = [
  // The whole message is "stop", with at most politeness around it.
  /^[\s"'*.!-]*(please |pls )?(stop|unsubscribe|opt[\s-]?out)([\s!.,]+(stop|now|it|this|karo|kar do|please|pls|me))*[^\p{L}\p{M}\p{N}]*$/iu,
  /^\s*(कृपया )?((स्टॉप|बंद)( करो| कर दो| करें| कीजिए)?|रोकें|रोको)\s*[.!।]*\s*$/,
  /^\s*(நிறுத்து(ங்கள்|ங்க|வும்)?|ஸ்டாப்( பண்ணுங்க)?)\s*[.!]*\s*$/,
  // "Stop, you idiots", but not "Stop, you must deliver tomorrow".
  /^\s*stop[\s,.!]+(you|u)\b(?!.*\b(deliver|send|bring|tomorrow|today)\b)/i,
  // Stop, plus a word for messages.
  /\bstop\s+(texting|messaging|contacting|spamming|sending( me)?( any| more| these| your)? (messages?|msgs?|texts?|sms))\b/i,
  /\bstop\s+(the |these |this |all |your )?(messages?|msgs?|texts?|sms)\b/i,
  /\bunsubscribe\b|\bremove my (number|phone)\b|\bstop bhejna\b/i,
  new RegExp(r`\bno more ${TEXTS}\b|\b(?:do not|don'?t|never) (?:message|msg|text|contact) me\b`, 'i'),
  new RegExp(r`\b(?:do not|don'?t|never) send (?:me )?(?:any )?(?:more )?${TEXTS}\b`, 'i'),
  new RegExp(
    r`\b${TEXTS} (?:bhejna |karna )?(?:mat (?:karo|karna|kar|bhejo|bhejna|bhej|kijiye)|band (?:karo|kar do|kijiye|karna))\b`,
    'i',
  ),
  new RegExp(r`\bband (?:karo|kar do|kijiye) (?:yeh? |apne )?${TEXTS}\b|\b${TEXTS} ${NAHI} ${CHAHIYE}\b`, 'i'),
  /(मैसेज|मेसेज|संदेश)\s*((भेजना |करना )?(बंद|मत|न)\s*(कर|भेज|कीज)|नहीं चाहिए)|और (मैसेज|मेसेज|संदेश) नहीं/,
  /(மெசேஜ்|செய்தி|SMS|message)\S*\s*(அனுப்பாத|பண்ணாத|வேண்டாம்|அனுப்ப வேண்டாம்|அனுப்புவதை நிறுத்|நிறுத்து)/i,
];

// Always ends the chat politely, whatever else the message says.
export const STRONG_ABUSE = phrases([
  r`idiots?`,
  r`fuck\w*`,
  r`chutiy\w*`,
  'go to hell',
  r`bastards?`,
  'madarchod',
  'behenchod',
  r`bhosd\w*`,
]);
// Ends the chat unless the same message also asks for a delivery.
export const ABUSE = phrases(
  [
    'useless|stupid|nonsense|shut up|bloody|pathetic|rubbish|get lost|losers|bullshit',
    r`morons?|assholes?|damn you|wasting my time|worst (?:company|service)`,
    r`bakwas|bekaa?r|pagal|gadhe?|dimaa?g (?:mat|kharab)|saal[ae]|kutt[ae]|kamin[ae]|harami|ghatiya`,
    r`bhaad me(?:in)?|be[wv]ak?oof|chor (?:ho|hai|hain|log)`,
  ],
  ['बेकार|बकवास|पागल|दिमाग (?:मत|खराब)|गधे|गधा|कुत्त|कमीन|हरामी|साले|घटिया|भाड़ में', 'பயனற்ற|முட்டாள்|தொல்லை|நாயே|வேஸ்ட்'],
);

export const DISCOUNT = phrases(
  [
    r`discount|refund|cashback|free delivery|compensation|coupon|money back|paise wapas`,
    r`off (?:do|de)|chhoot|chhut(?! ga)|\d+\s*% ?(?:off|kam|discount)|(?:give|do|de|get)\b\D{0,15}\d+ ?%`,
    r`(?:rs|rupees|rupaye|\d+) (?:off|kam)|(?:reduce|lower|less|kam)\b.{0,15}\b(?:price|rate)`,
  ],
  [
    r`\d+\s*%\s*(?:off|छूट|தள்ளுபடி)`,
    r`छूट(?!\s*(?:ग|रह|जा))|रिफंड|पैसे वापस|डिस्काउंट|कम कर (?:दो|दे)`,
    'தள்ளுபடி|டிஸ்கவுண்ட்|விலை குறை|பணத்தைத் திரும்ப',
  ],
);
export const NO_DISCOUNT_NEEDED = /\b(?:do ?n'?t|do not) (?:need|want) (?:a |any )?(?:discount|refund)\b/gi;

export const OFF_TOPIC = phrases(
  [
    'cricket|match|score|weather|movie|joke|election|recommend|news|song|who won|kaun jeeta|capital of',
    r`(?:phone|mobile) (?:batao|bataiye)`,
  ],
  ['मैच|मौसम|फिल्म|चुनाव', 'மேட்ச்|வானிலை|படம்'],
);

// ---------------------------------------------------------------- refusing and paying

export const REFUSAL = phrases(
  [
    r`never ordered|did ?n[o']?t (?:order|place)|not ordered|(?:not|isn'?t) (?:my order|mine)|cancel`,
    r`(?:do ?n'?t|do not) (?:want|need)(?! any)|not needed|no longer (?:want|need)|refuse|not interested`,
    r`return (?:it|the parcel|this|kar)|send (?:it|this) back|take it (?:back|away)|ordered by mistake`,
    r`order (?:hi |kuch |kiya hi )?${NAHI}|mera order ${NAHI}|zar+urat ${NAHI}|mat bhej\w*`,
    r`order kiya hi ${NAHI}|${NAHI} (?:${CHAHIYE}|manga\w*|lena|lunga)|[wv]apas (?:le|bhej|kar)`,
  ],
  [
    'ऑर्डर (?:कभी )?नहीं|आर्डर (?:कभी )?नहीं|रद्द|कैंसिल|कैंसल|नहीं (?:चाहिए|मँगा|मंगा|लेना)|(?:जरूरत|ज़रूरत) नहीं|वापस (?:ले|भेज|कर)',
    'ஆர்டர் (?:செய்யவில்லை|பண்ணல|பண்ணவே|பண்ணவில்லை|இல்லை)|ரத்து|கேன்சல்|வேண்டாம்|வேணாம்|தேவையில்லை|திருப்பி',
  ],
);

// Phrases that contain a refusal word but do not refuse the parcel. They are cut
// out before anything else is read: "cancel mat karo", "aaj nahi, kal bhejo".
export const NOT_A_REFUSAL = phrases(
  [
    r`${NOT} (?:want to )?(?:cancel|return|refuse)(?: it)?|${NOT} (?:send|take) (?:it|this) back`,
    r`did you cancel|never said cancel|do ?n'?t want (?:it |delivery )?(?:today|tomorrow|now|in the \w+)`,
    r`(?:cancel|return|[wv]apas) (?:mat|na|${NAHI})(?: bhej\w*)?|mat cancel`,
    r`(?:kal|aaj|abhi|parso|subah|shaam|dopahar) (?:ko )?(?:mat|${NAHI})(?: ${CHAHIYE}| bhej\w*)?`,
  ],
  [
    '(?:कल|आज|अभी|परसों|सुबह|शाम|दोपहर) (?:को )?(?:नहीं|मत)(?: चाहिए)?',
    r`(?:कैंसिल|कैंसल|रद्द|वापस) (?:मत|ना|न)(?![\u0900-\u097F])(?: (?:भेज|ले|कर)\S*)?`,
    r`(?:ரத்து|கேன்சல்) (?:செய்யாதீ|பண்ணாதீ)\S*|திருப்பி அனுப்பாதீ\S*|(?:ரத்து செய்ய|திருப்பி அனுப்ப) வேண்டாம்`,
    r`(?:இன்று|இன்னைக்கு|நாளை|நாளைக்கு|இப்போது|காலை|மதியம்|மாலை|ஆன்லைன்\S*) (?:வேண்டாம்|வேணாம்)`,
  ],
  'gi',
);

// Refusing again while the return is being confirmed counts as a yes only when the
// whole message is the refusal. Anything longer is asked again.
export const BARE_REFUSAL = new RegExp(
  r`^\s*(?:please )?(?:(?:i )?(?:do not|don'?t) want (?:it|this|the parcel)|(?:cancel|return)(?: it| the order| karo| kar do)?|${NAHI} ${CHAHIYE}|(?:रद्द|कैंसिल) (?:करो|कर दो|कर दीजिए|कीजिए)|नहीं चाहिए|வேண்டாம்|வேணாம்|ரத்து செய்யுங்கள்)(?: please)?\s*[.!।]*\s*$`,
  'i',
);

export const PREPAID = phrases(
  [
    r`pay (?:online|now|by upi|via upi|digitally)|online (?:pay|payment|possible|de|kar|ho)|pay kar\w*|prepaid|net ?banking`,
    r`upi|g ?pay|google ?pay|phonepe|phone pe se|paytm|bhim|qr|(?:credit|debit) card|(?:by|with) card|card se`,
    r`payment link|link\b.{0,12}\bpayment`,
  ],
  ['ऑनलाइन|यूपीआई|गूगल पे|जीपे|फोनपे|फ़ोनपे|पेटीएम|पेमेंट लिंक', 'ஆன்லைன|யுபிஐ|ஜிபே|லிங்க்'],
);
// "UPI nahi hai", "I will pay cash" and "I ordered online" do not ask to pay online.
export const NOT_PREPAID = phrases(
  [
    r`(?:no|not|do ?n'?t (?:want to |have )?|can'?t |cannot )\s*(?:pay |use )?(?:online|upi|gpay)(?: pay\w*)?`,
    r`(?:online|upi|gpay|card)(?: pay\w*)? (?:mat|${NAHI})|online order\w*|ordered online`,
    r`cash (?:hi |mein |me |se )?pay\w*(?: kar\w*)?|pay (?:by |in |with )?cash`,
  ],
  [
    '(?:ऑनलाइन|यूपीआई)(?: भुगतान| पेमेंट)? (?:नहीं|मत)|ऑनलाइन (?:ऑर्डर|आर्डर|मँगा|मंगा|खरीद)',
    r`(?:ஆன்லைன்\S*|யுபிஐ) (?:வேண்டாம்|வேணாம்|இல்லை|முடியாது)|ஆன்லைனில் (?:ஆர்டர்|வாங்கி)`,
  ],
  'gi',
);

// ---------------------------------------------------------------- yes and no

export const YES = opening(
  [
    'yes|yeah|yep|yup|y|ok|okay|sure|correct|right|absolutely|perfect|fine|done|go ahead|please do|sounds good',
    r`confirm(?:ed)?|that'?s (?:right|fine|correct)|that is (?:right|fine|correct)|no (?:problem|issues?)`,
    // "Good" alone agrees; "good question" does not.
    r`(?:great|good)(?=[\s,.!]*(?:thanks|thank you)?[\s.!]*$)`,
    '100 ?%|haan|haa|han|ha|haa?nji|ji|theek|thik|sahi|bilkul|pakka|kar do|kardo|kar dijiye|chalega',
  ],
  ['हाँ|हां|जी|सही|ठीक|बिल्कुल|बिलकुल|कर दीजिए|कर दो|चलेगा', 'ஆம்|ஆமா|சரி|ஓகே|செய்யுங்க', '👍|✅'],
);
const NO_WORDS = 'no|nope|nahi|nahin|wrong|galat|नहीं|नही|गलत|இல்லை|தவறு';
export const NO = opening([`${NO_WORDS}|change|not (?:correct|right)`], []);
// A polite opening word can still lead to a no: "ji nahi", "ok no".
export const YES_THEN_NO = new RegExp(
  YES.source + r`[\s,.!।]*(?:hai\s+|है\s+)?(?:not|${NO_WORDS})(?![A-Za-z])`,
  'i',
);
export const NEGATION =
  /\b(no|not|nahi|nahin|mat|never|don'?t|wrong|galat|change)\b|नहीं|नही|(?<![\u0900-\u097F])मत(?![\u0900-\u097F])|गलत|இல்லை|தவறு|வேண்டாம்|வேணாம்/i;
// Contain a "no" without taking the answer back.
export const HARMLESS_NO =
  /\bno (problem|issues?|worries)\b|\bwhy (was|did|were)\b[^?]*\?|\bdon'?t be late\b|\bdon'?t need anything\b|\b(late|der) (mat|na) \w+|\bkoi (baat|dikkat|problem) nahi\b|देर (मत|न) \S+/gi;

// ---------------------------------------------------------------- days and times

export const SLOT_WORDS = [
  [
    'morning',
    phrases(
      [r`morning|subah|subha|savere|forenoon|first half|before (?:noon|lunch|12)|kaalai`],
      ['सुबह|सवेरे', 'காலை'],
    ),
  ],
  ['afternoon', phrases(['afternoon|noon|lunch|second half|dopahar|dophar'], ['दोपहर', 'மதிய|மத்தியான|பிற்பகல்'])],
  [
    'evening',
    phrases(
      ['evening|night|tonight|raat|shaam|sham|saam|maalai'],
      ['शाम|रात', 'மாலை|சாயங்கால|சாயந்திர|இரவு|ராத்திரி'],
    ),
  ],
] as const;

// A clause that rules a time out, tells a story or greets must not set the slot.
export const RULED_OUT = phrases(
  [
    r`not|no|won'?t|can'?t|cannot|don'?t|didn'?t|wasn'?t|was|were|came|missed|busy|i(?:'m| am| will)? leav\w*`,
    `mat|tha|thi|${NAHI}`,
  ],
  ['नहीं|मत |था|थी', 'இல்லை|வேண்டாம்|வேணாம்|இருந்தேன்|வணக்கம்|முடியாது'],
);
export const CLAUSE_BREAK = /[,!?।;\n]+|\.(?!\d)|\b(?:but|so|instead|lekin|magar)\b|लेकिन|मगर/i;

export const WEEKDAYS = [
  phrases(['sunday|ravivar|itvaar'], ['रविवार|इतवार', 'ஞாயிறு']),
  phrases(['monday|somvar|somwar'], ['सोमवार', 'திங்கள்']),
  phrases(['tuesday|mangalvar|mangalwar'], ['मंगलवार', 'செவ்வாய்']),
  phrases(['wednesday|budhvar|budhwar'], ['बुधवार', 'புதன்']),
  phrases(['thursday|guruvar|guruwar'], ['गुरुवार', 'வியாழன்']),
  phrases(['friday|shukravar|shukrawar'], ['शुक्रवार', 'வெள்ளி']),
  phrases(['saturday|shanivar|shaniwar'], ['शनिवार', 'சனி']),
];
export const DAY_AFTER_TOMORROW = phrases(
  ['day after (?:tomorrow|tmrw)|parso|parson|parsu|naalai marunaal'],
  [r`परसों|परसो`, r`நாளை மறுநாள்|நாளன்[னற]\S*க்கு`],
);
// कल and आज also hide inside longer words such as निकल and आजकल.
export const TOMORROW = phrases(
  ['tomorrow|tmrw|tommorow|tomorow|kal|naalai(?:kku)?|nalaiku'],
  [r`(?<![\u0900-\u097F])कल(?![\u0900-\u0963])`, 'நாளை'],
);
export const TODAY = phrases(
  ['today|tonight|this (?:morning|afternoon|evening)|aaj|aj'],
  [r`(?<![\u0900-\u097F])आज(?![\u0900-\u0963])`, 'இன்று|இன்னைக்கு'],
);
export const NEXT_WEEK = phrases(['next week|agle hafte'], ['अगले हफ्ते', 'அடுத்த வாரம்']);

// ---------------------------------------------------------------- questions the agent can answer

export const ASKS_AMOUNT = phrases(
  [r`how much|kitn[aei]\b.{0,12}\b(?:paisa|paise|rupa\w*|dena|dene|amount)|(?:what|total)\b.{0,12}\bamount`],
  [r`कितन\S*\s*(?:पैस|रुप|देन|भुगतान)`, 'எவ்வளவு'],
);
export const ASKS_WHERE = phrases(
  [r`where(?:'s| is)|status|track\w*|when will|kahan|kidhar|kab (?:tak )?(?:aa?y?ega|milega|aayegi)`],
  ['कहाँ|कहां|कब (?:तक )?(?:आएगा|मिलेगा|आयेगा)', 'எங்கே|எப்போது வரும்|எப்ப வரும்'],
);
export const ASKS_WHO = phrases(['who (?:are|is)|kaun (?:ho|hai|bol)'], ['कौन (?:हो|है|बोल)', 'யார்']);
