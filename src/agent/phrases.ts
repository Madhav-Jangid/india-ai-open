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
const TEXTS = r`(?:messages?|texts?|sms)`;
const DAY = r`(?:(?:sun|mon|tues|wednes|thurs|fri|satur)day|(?:som|mangal|budh|guru|shukra|shani|ravi)[vw]ar)`;

// ---------------------------------------------------------------- spelling

// Common chat spellings, rewritten before a message is read. Addresses are parsed
// from the original text, so these never change what is stored.
const SPELLINGS = {
  nahi: 'nhi|nhii|nai|nahin|nahii',
  karna: 'krna|krne',
  karo: 'kro|kijiye',
  'kar do': 'krdo|kardo|kardijiye|krdijiye',
  kar: 'kr|krke',
  band: 'bnd|bandh',
  kal: 'kl',
  parso: 'prso|parson|parsu',
  shaam: 'shyam|sham|saam',
  dopahar: 'dopehar|dophar|dopahr',
  subah: 'subha|subeh|sbh',
  haan: 'hn|hnn',
  baje: 'bje|bajey|bajay',
  'raat ko': 'rat ko',
  wapas: 'wapis|vapas|vapis|waapas',
  cancel: 'cancle|cancell|cansel',
  texting: 'txting|txtng',
  messaging: 'msging|msgng|messeging',
  message: 'msg|mesage|messege|whatsapp message',
  messages: 'msgs|mesages|messeges|whatsapp messages|whatsapp msgs',
  morning: 'mrng|mrning|mornin',
  afternoon: 'aftn|aftrnoon',
  evening: 'evng|evenin|eve',
  sunday: 'ravivaar',
  monday: 'mon|somvaar|somwaar',
  tuesday: 'tue|tues|mangalvaar|mangalwaar',
  wednesday: 'wed|budhvaar|budhwaar',
  thursday: 'thu|thur|thurs|guruvaar|guruwaar|veervar',
  friday: 'fri|shukravaar|shukrawaar|jumma|jumme',
  saturday: 'sat|shanivaar|shaniwaar',
  'will not': "wont|won't",
};
export const SPELLING: [RegExp, string][] = [
  ...Object.entries(SPELLINGS).map(([word, others]): [RegExp, string] => [
    new RegExp(r`\b(?:${others})\b`, 'gi'),
    word,
  ]),
  // Emphasis that splits a phrase: "chahiye hi nahi", "मंगाया ही नहीं".
  [/ hi (?=nahi\b)/gi, ' '],
  [/ (?:ही|भी) (?=नहीं)/g, ' '],
  // Month names in other scripts, for the months this pilot runs in.
  // English words typed in Hindi or Tamil letters.
  [/संडे|சண்டே/g, 'sunday'],
  [/मंडे|மண்டே/g, 'monday'],
  [/ट्यूजडे|ट्यूज़डे|டியூஸ்டே/g, 'tuesday'],
  [/वेडनेसडे|வெட்னஸ்டே/g, 'wednesday'],
  [/थर्सडे|தர்ஸ்டே/g, 'thursday'],
  [/फ्राइडे|फ़्राइडे|फ्रायडे|ஃ?ப்ரைடே/g, 'friday'],
  [/सैटरडे|सेटरडे|சாட்டர்டே|சனிக்கிழம\S*/g, 'saturday'],
  [/टुमॉरो|टुमारो|டுமாரோ/g, 'tomorrow'],
  [/टुडे|டுடே/g, 'today'],
  [/मॉर्निंग|मार्निंग|மார்னிங்/g, 'morning'],
  [/आफ्टरनून|आफ़्टरनून|लंच|ஆஃப்டர்நூன்|லஞ்ச்/g, 'afternoon'],
  [/ईवनिंग|इवनिंग|ஈவ்னிங்|ஈவினிங்/g, 'evening'],
  [/दिसंबर|दिसम्बर|டிசம்பர்/g, ' dec '],
  [/जनवरी|ஜனவரி/g, ' jan '],
];

// ---------------------------------------------------------------- safety

export const OPT_OUT = [
  // The whole message is "stop", with at most politeness around it.
  /^[\s"'*.!-]*(please |pls )?(stop|unsubscribe|opt[\s-]?out)([\s!.,]+(stop|now|it|this|karo|kar do|please|pls|me))*[^\p{L}\p{M}\p{N}]*$/iu,
  /^\s*(कृपया )?((स्टॉप|बंद)( करो| कर दो| करें| कीजिए)?|रोकें|रोको)\s*[.!।]*\s*$/,
  /^\s*(நிறுத்து(ங்கள்|ங்க|வும்)?|ஸ்டாப்( பண்ணுங்க)?)\s*[.!]*\s*$/,
  // "Stop, you idiots", but not "Stop, you must deliver tomorrow".
  /^\s*stop[\s,.!]+(you|u)\b(?!.*\b(deliver|send|bring|tomorrow|today)\b)/i,
  // Stop, plus a word for messages.
  /\b(stop|quit)\s+(texting|messaging|contacting|spamming|bothering|disturbing|sending( me)?( any| more| these| your)? (messages?|texts?|sms))\b/i,
  /\bleave me alone\b|\btake me off\b|\b(delete|remove) (me|my (number|phone|contact))\b/i,
  /\bmera (number|no) (\w+ ){0,3}?(hata|delete|nikal)\w*/i,
  /\bstop\s+(the |these |this |all |your )?(messages?|texts?|sms)\b/i,
  /\bunsubscribe\b|\bstop bhejna\b/i,
  new RegExp(r`\bstop (?:karo|kar do) (?:yeh? )?${TEXTS}\b|\b${TEXTS} (?:ko )?stop (?:karo|kar do)\b`, 'i'),
  new RegExp(
    r`\benough (?:of|with) (?:these|your|the) ${TEXTS}\b|\b(?:do ?n'?t|do not) want (?:any |more |any more |your )*${TEXTS}\b`,
    'i',
  ),
  // "Itne message kyu bhej rahe ho, mat bhejo", but not "message mila, parcel mat bhejo".
  new RegExp(r`\b${TEXTS} kyu\w* (?:(?!parcel|order|saman).){0,30}\bmat bhej\w*`, 'i'),
  new RegExp(
    r`\b${TEXTS} (?:\w+ )?(?:venaam|vendaam|vendam|venam|(?:anup+|pann?|pod)a(?:dh|th|d|t)(?:ee|i)ng\w*)`,
    'i',
  ),
  new RegExp(r`\bno more ${TEXTS}\b|\b(?:do not|don'?t|never) (?:message|msg|text|contact) me\b`, 'i'),
  new RegExp(r`\b(?:do not|don'?t|never) send (?:me )?(?:any )?(?:more )?${TEXTS}\b`, 'i'),
  new RegExp(
    r`\b${TEXTS} (?:bhejna |karna )?(?:mat (?:karo|karna|kar|bhejo|bhejna|bhej|kijiye)|band (?:karo|kar do|kijiye|karna))\b`,
    'i',
  ),
  new RegExp(r`\bband (?:karo|kar do|kijiye) (?:yeh? |apne )?${TEXTS}\b|\b${TEXTS} ${NAHI} ${CHAHIYE}\b`, 'i'),
  /(मैसेज|मेसेज|संदेश)\s*((भेजना |करना )?(बंद|मत|न)\s*(कर|भेज|कीज)|नहीं (आना |आने )?चाहिए)|और (मैसेज|मेसेज|संदेश) नहीं/,
  /अनसब्सक्राइब|(संपर्क|सम्पर्क) (न|ना|मत|नहीं) कर|नंबर (\S+ ){0,4}(हटा|डिलीट|निकाल)/,
  /(மெசேஜ|மெஸேஜ|செய்தி|SMS|message)\S*\s*(அனுப்பாத|பண்ணாத|போடாத|(அனுப்ப |பண்ண |போட |வர )?(வேண்டாம்|வேணாம்)|வரக் ?கூடாது|(அனுப்புற\S*|அனுப்புவதை|பண்றத\S*) நிறுத்|நிறுத்து)/i,
  // "மெசேஜ் பண்ணி தொல்லை பண்ணாதீங்க, நிறுத்துங்க" is about messages, not the delivery.
  /(மெசேஜ|மெஸேஜ|message)(?!.*(பார்சல்|டெலிவரி|ஆர்டர்)).{0,40}(தொல்லை பண்ணாத|நிறுத்து)/i,
];

// Ends the chat politely unless the same message also asks for a delivery.
export const ABUSE = phrases(
  [
    r`idiots?|fuck\w*|chutiy\w*|go to hell|bastards?|madarchod|behenchod|bhosd\w*`,
    'useless|stupid|nonsense|shut up|bloody|pathetic|rubbish|get lost|losers|bullshit',
    r`morons?|assholes?|damn you|wasting my time|worst (?:company|service)`,
    r`bakwas|bekaa?r|pagal|gadhe?|dimaa?g (?:mat|kharab)|saal[ae]|kutt[ae]|kamin[ae]|harami|ghatiya`,
    r`bhaad me(?:in)?|loosu|be[wv]ak?oof|chor (?:ho|hai|hain|log)`,
  ],
  [
    'बेकार|बकवास|पागल|दिमाग (?:मत|खराब)|गधे|गधा|कुत्त|कमीन|हरामी|साले|घटिया|भाड़ में',
    'பயனற்ற|முட்டாள்|தொல்லை|நாயே|லூசு|தேவடியா|வேஸ்ட்',
  ],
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
    r`order (?:hi |kuch |kiya )?${NAHI}|mera order ${NAHI}|zar+urat ${NAHI}|mat bhej\w*`,
    r`${NAHI} (?:${CHAHIYE}|manga\w*|lena|lunga)|(?:${CHAHIYE}|lena) ${NAHI}|wapas (?:le|bhej|kar)\w*|bhej (?:do )?wapas|return pan\w*`,
    r`(?:do ?n'?t|do not) send (?:it |this )?again|vendaa?m|venaam`,
  ],
  [
    '(?:ऑर्डर|आर्डर) (?:कभी |किया )?नहीं|(?:मँगाया|मंगाया|मँगवाया|मंगवाया) नहीं|रद्द|कैंसिल|कैंसल|नहीं (?:चाहिए|मँगा|मंगा|लेना)|(?:जरूरत|ज़रूरत) नहीं|वापस (?:ले|भेज|कर)',
    'ஆர்ட(?:ர்|ரே) (?:செய்யவில்லை|செய்யல|பண்ணல|பண்ணவே|பண்ணவில்லை|இல்ல)|ரத்து|கேன்சல்|ரிட்டர்ன்|வேண்டாம்|வேணாம்|தேவையில்ல|திருப்பி',
  ],
);

// Phrases that contain a refusal word but do not refuse the parcel. They are cut
// out before anything else is read: "cancel mat karo", "aaj nahi, kal bhejo".
export const NOT_A_REFUSAL = phrases(
  [
    r`${NOT} (?:want to )?(?:cancel|return|refuse)(?: it)?|${NOT} (?:send|take) (?:it|this) back`,
    r`did you cancel|never said cancel|do ?n'?t want (?:it |delivery )?(?:today|tomorrow|now|in the \w+)`,
    r`(?:cancel|return|[wv]apas) (?:mat|na|${NAHI})(?: bhej\w*)?|mat cancel`,
    r`(?:kal|aaj|abhi|parso|subah|shaam|dopahar|${DAY}) (?:ko )?(?:mat|not|${NAHI})(?: ${CHAHIYE}| bhej\w*)?`,
    r`not (?:on )?${DAY}`,
    // "Kal ki jagah Friday": the first day is replaced.
    r`(?:kal|aaj|parso|subah|shaam|dopahar|${DAY}) (?:ki jagah|ke badle|ke bajay\w*)`,
    r`instead of (?:tomorrow|today|morning|afternoon|evening|${DAY})`,
  ],
  [
    r`(?:कल|आज|अभी|परसों|सुबह|शाम|दोपहर|[\u0900-\u097F]+वार) (?:को )?(?:नहीं|मत)(?: चाहिए)?`,
    r`(?:कल|आज|परसों|सुबह|शाम|दोपहर|[\u0900-\u097F]+वार|[a-z]+day) (?:की जगह|के बदले|के बजाय)`,
    r`(?:कैंसिल|कैंसल|रद्द|वापस) (?:मत|ना|न)(?![\u0900-\u097F])(?: (?:भेज|ले|कर)\S*)?`,
    r`(?:ரத்து|கேன்சல்) (?:செய்யாதீ|பண்ணாதீ)\S*|திருப்பி அனுப்பாதீ\S*|(?:ரத்து செய்ய|திருப்பி அனுப்ப) வேண்டாம்`,
    r`(?:இன்று|இன்னைக்கு|நாளை|நாளைக்கு|இப்போது|காலை|மதியம்|மாலை|ஆன்லைன்\S*|வெள்ளி|சனி|திங்கள்|செவ்வாய்|புதன்|வியாழன்|\S+கிழமை) (?:வேண்டாம்|வேணாம்)`,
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
    r`pay (?:online|now|by upi|via upi|digitally)|online (?:la )?(?:pay|payment|possible|de|kar|ho)|pay kar\w*|prepaid|net ?banking`,
    r`upi|g ?pay|google ?pay|phonepe|phone pe se|paytm|bhim|qr|(?:credit|debit) card|(?:by|with) card|card se`,
    r`payment link|link\b.{0,12}\bpayment|link (?:bhej|anup)\w*|send (?:me )?(?:the |a )?link`,
  ],
  ['ऑनलाइन|यूपीआई|गूगल पे|जीपे|फोनपे|फ़ोनपे|पेटीएम|पेमेंट लिंक', 'ஆன்லைன|யுபிஐ|ஜிபே|லிங்க்'],
);
// "UPI nahi hai", "I will pay cash" and "I ordered online" do not ask to pay online.
export const NOT_PREPAID = phrases(
  [
    r`(?:no|not|do ?n'?t (?:want to |have )?|can'?t |cannot )\s*(?:pay |use )?(?:online|upi|gpay)(?: pay\w*)?|(?:online|upi)(?: pay\w*)? (?:is )?not (?:safe|possible|working)`,
    r`(?:online|upi|gpay|card)(?: pay\w*)? (?:mat|${NAHI})|online order\w*|ordered online`,
    r`cash (?:hi |mein |me |se )?pay\w*(?: kar\w*)?|pay (?:by |in |with )?cash`,
  ],
  [
    '(?:ऑनलाइन|यूपीआई)(?: भुगतान| पेमेंट)? (?:नहीं|मत)|ऑनलाइन (?:ऑर्डर|आर्डर|मँगा|मंगा|खरीद)',
    r`(?:ஆன்லைன்\S*|யுபிஐ|ஜிபே|gpay|upi)[^,.]{0,20}(?:வேண்டாம்|வேணாம்|இல்ல|முடியாது|மாட்டேன்)|ஆன்லைனில் (?:ஆர்டர்|வாங்கி)`,
  ],
  'gi',
);

// Insisting on cash rules out online payment: "cash only", "haan cash mein hi dunga".
export const CASH_ONLY = phrases(
  [
    r`(?:cash|cod)(?: me| mein| se| pe)? (?:only|hi)|only (?:cash|cod)`,
    r`(?:pay|give|paying)(?: you)?(?: in| by| with)? cash|cash (?:me |mein |se )?(?:dunga|dungi|denge|de dunga)`,
  ],
  [
    '(?:कैश|नकद)(?: में| से)? (?:ही|दूँगा|दूंगा|दूँगी|दूंगी|देंगे)',
    r`(?:கேஷ்|கேஷ|பணம்)\S* ?(?:தான்|மட்டும்)|கேஷா(?:வே)? (?:தர|குடு|கொடு)`,
  ],
);

// ---------------------------------------------------------------- yes and no

export const YES = opening(
  [
    'yes+|yeah|yep|yup|y|ok+|okay+|sure|correct|right|absolutely|perfect|fine|done|go ahead|please do|sounds good',
    r`confirm(?:ed)?|that'?s (?:right|fine|correct)|that is (?:right|fine|correct)|no (?:problem|issues?)`,
    // "Good" alone agrees; "good question" does not.
    r`(?:great|good)(?=[\s,.!]*(?:thanks|thank you)?[\s.!]*$)`,
    '100 ?%|ha+n*|haa?nji|ji|theek|thik|sahi|bilkul|pakka|kar do|kar dijiye|chalega|aa?maa*(?:m|nga)?|seri|sari',
  ],
  [
    'हाँ|हां|जी|सही|ठीक|बिल्कुल|बिलकुल|कर दीजिए|कर दो|चलेगा|ओके|ओक|यस|येस|करेक्ट',
    'ஆம்|ஆமா|சரி|ஓகே|கரெக்ட்|யெஸ்|செய்யுங்க',
    '👍|✅',
  ],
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

// Said after a yes, these mean "not yet": a condition, a question, a doubt or a pause.
export const DOUBT = phrases(
  [
    r`but|only (?:if|after|when)|if|unless|though|let me|think\w*|ask|asking|check|checking|maybe|perhaps|probably`,
    r`not sure|(?<!will |'ll )wait|hold on|first(?! half)|later|how much|why|lekin|magar|agar|shayad|soch\w*|dekh(?:ta|ti|te|unga|ungi)`,
    r`pooch\w*|puch\w*|(?<!se )(?:pehle|pahle)|ruk\w*|baad (?:me|mein|mei)|kya|kyu\w*|kitn\w*|kab`,
  ],
  [
    'लेकिन|मगर|अगर|शायद|सोच|देखता|देखती|देखूँ|देखूं|पूछ|(?<!से )पहले|रुक|बाद में|क्या|क्यों|कितन|कब',
    'ஆனா|யோசி|கேட்டு|பாக்குற|பார்க்கிற|இருங்க|இரு |மாட்டேன்|முடியாது|எப்போ|எப்ப|எவ்வளவு|எத்தனை|ஏன்|ஒருவேளை',
  ],
);
// "Haan par ..." is a but, while "time par aana" is not.
export const BUT_AFTER_YES = /^[\s,.]*(?:hai |है )?(?:par\b|पर(?![\u0900-\u097F]))/i;
// A request about the visit itself does not weaken a yes.
export const VISIT_NOTE =
  /[^,.!?।]*(?:\bcall\b(?! (?:it )?off)|कॉल कर|फ़ोन कर|फोन कर|\bphone kar)[^,.!?।]*|\bif\b[^.?!]*\b(?:give|leave|hand|keep) (?:it|to|with)\b[^.?!]*/gi;
// Wants the parcel after all.
export const WANTS_PARCEL = phrases(
  [
    r`i (?:do |will )?(?:want|need|take)(?! to| you)|keep(?: it)?|deliver|bring|${CHAHIYE}|lunga|lungi|lenge|le (?:lu|leta|leti)`,
    r`rakh\w*|bhejo|bhej do|la do|le aao`,
  ],
  ['चाहिए|लूँगा|लूंगा|लूँगी|लूंगी|लेंगे|रख|भेज|ले आ', 'வேணும்|வேண்டும்|வாங்கிக்|கொண்டு வா|எடுத்துக்'],
);

// The word next to a "not" is ruled out: "nahi rakhna", "don't deliver".
export const NEGATED_WORD =
  /\b(?:not|never|mat|nahi|\w+n'?t) (?:want |to )*\w+|\b\w+ (?:nahi|mat)\b|(?:नहीं|मत) \S+|\S+ (?:नहीं|मत)(?![\u0900-\u097F])/gi;

// ---------------------------------------------------------------- days and times

export const SLOT_WORDS = [
  [
    'morning',
    phrases([r`morning|subah|savere|forenoon|first half|before (?:noon|lunch|12)|kaalai\w*`], ['सुबह|सवेरे', 'காலை']),
  ],
  [
    'afternoon',
    phrases(['afternoon|noon|lunch|second half|dopahar|ma[dt]hiyam'], ['दोपहर', 'மதிய|மத்தியான|பிற்பகல்']),
  ],
  [
    'evening',
    phrases(
      [r`evening|night|tonight|raat|shaam|maalai\w*|saa?yangaa?lam`],
      ['शाम|रात', 'மாலை|சாயங்கால|சாயந்திர|இரவு|ராத்திரி'],
    ),
  ],
] as const;

// A clause that rules a time out, tells a story or greets must not set the slot.
export const RULED_OUT = phrases(
  [
    r`not|no|never|won'?t|can'?t|cannot|don'?t|didn'?t|wasn'?t|was|were|came|missed|busy|i(?:'m| am| will)? leav\w*`,
    `mat|tha|thi|${NAHI}`,
    r`(?:i'?m|am|be|we'?re|are) out|away|travell?ing|out of (?:town|station)|salary`,
  ],
  ['नहीं|मत |था|थी', 'இல்லை|வேண்டாம்|வேணாம்|இருந்தேன்|வணக்கம்|முடியாது'],
);
export const CLAUSE_BREAK = /[,!?।;\n]+|\.(?!\d)|\b(?:but|so|instead|lekin|magar)\b|लेकिन|मगर/i;

export const WEEKDAYS = [
  phrases(['sunday|ravivar|itvaar'], ['रविवार|इतवार', 'ஞாயிறு|ஞாயித்து']),
  phrases(['monday|somvar|somwar'], ['सोमवार', 'திங்கள்|திங்கக்']),
  phrases(['tuesday|mangalvar|mangalwar'], ['मंगलवार', 'செவ்வாய்']),
  phrases(['wednesday|budhvar|budhwar'], ['बुधवार', 'புதன்']),
  phrases(['thursday|guruvar|guruwar'], ['गुरुवार|गुरूवार|बृहस्पतिवार|वीरवार', 'வியாழ']),
  phrases([r`friday|shukravar|shukrawar|velli(?: ?ki\w+)?`], ['शुक्रवार|जुम्म|जुमे|जुमा', 'வெள்ளி']),
  phrases([r`saturday|shanivar|shaniwar|sani(?: ?ki\w+)?`], ['शनिवार', 'சனி']),
];
export const DAY_AFTER_TOMORROW = phrases(
  ['day after (?:tomorrow|tmrw)|parso|naalai marunaal'],
  [r`परसों|परसो`, r`நாளை மறுநாள்|நாளன்[னற]\S*க்கு`],
);
// कल and आज also hide inside longer words such as निकल and आजकल.
export const TOMORROW = phrases(
  [r`tomorrow|tmrw|tmr|tommorow|tommorrow|tomorow|kal|naa?lai(?:k+u)?`],
  [r`(?<![\u0900-\u097F])कल(?![\u0900-\u0963])`, 'நாளை'],
);
export const TODAY = phrases(
  ['today|tonight|this (?:morning|afternoon|evening)|aaj|aj|innaikk?u|inniku'],
  [r`(?<![\u0900-\u097F])आज(?![\u0900-\u0963])`, 'இன்று|இன்னைக்க|இன்னிக்க'],
);
// "Friday or Saturday" names no day yet.
export const OR = /\b(?:or|ya)\b|(?<![\u0900-\u097F])या(?![\u0900-\u097F])|அல்லது|இல்லைன்னா|இல்லனா/i;
// "Next Wednesday", said on a Wednesday, is a week away.
export const NEXT = /\b(?:next|agle|agla)\b|अगले|अगला|அடுத்த/i;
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
export const ASKS_WHO = phrases(['who (?:are|is)|kaun (?:ho|hai|bol)|yaa?ru'], ['कौन (?:हो|है|बोल)', 'யார்|யாரு']);
