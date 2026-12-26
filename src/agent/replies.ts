// All customer-facing text. Replies are templates, so the agent has no way to
// promise a discount or refund.
import { prettyDate } from '../lib/dates.ts';
import type { Language, Slot } from '../types.ts';

type Table = Record<Language, string>;
const t = (en: string, hinglish: string, hi: string, ta: string): Table => ({ en, hinglish, hi, ta });

const SLOT_WORDS: Record<Slot, Table> = {
  morning: t('morning', 'subah', 'सुबह', 'காலை'),
  afternoon: t('afternoon', 'dopahar', 'दोपहर', 'மதியம்'),
  evening: t('evening', 'shaam', 'शाम', 'மாலை'),
};
const LOCALE: Table = t('en-IN', 'en-IN', 'hi-IN', 'ta-IN');

const TEXT = {
  greeting: t(
    'Hi {name}, this is Dellivery, delivering your {brand} order.',
    'Namaste {name}, Dellivery se, aapka {brand} order.',
    'नमस्ते {name}, हम Dellivery से हैं, आपके {brand} ऑर्डर के लिए।',
    'வணக்கம் {name}, உங்கள் {brand} ஆர்டர் குறித்து Dellivery-லிருந்து.',
  ),
  greeting_formal: t(
    'Dear {name}, this is Dellivery, delivering your {brand} order.',
    'Namaste {name} ji, Dellivery se, aapka {brand} order.',
    'आदरणीय {name} जी, हम Dellivery से हैं, आपके {brand} ऑर्डर के लिए।',
    'மதிப்பிற்குரிய {name}, உங்கள் {brand} ஆர்டர் குறித்து Dellivery-லிருந்து.',
  ),
  open_CUSTOMER_NOT_REACHABLE: t(
    'We could not reach you today. When should we try again? Tell us a day and morning, afternoon or evening.',
    'Aaj hum aap tak nahi pahunch paaye. Dobara kab aayein? Din aur subah, dopahar ya shaam batayein.',
    'आज हम आप तक नहीं पहुँच पाए। दोबारा कब आएँ? दिन और सुबह, दोपहर या शाम बताइए।',
    'இன்று உங்களைத் தொடர்பு கொள்ள முடியவில்லை. மீண்டும் எப்போது வரலாம்? நாளையும் காலை, மதியம் அல்லது மாலை என்பதையும் சொல்லுங்கள்.',
  ),
  open_ADDRESS_ISSUE: t(
    'We could not find your address. Please send the full address with house number, a landmark and the pincode.',
    'Aapka address nahi mila. Ghar number, landmark aur pincode ke saath poora address bhejein.',
    'आपका पता नहीं मिला। कृपया मकान नंबर, लैंडमार्क और पिनकोड के साथ पूरा पता भेजें।',
    'உங்கள் முகவரியைக் கண்டுபிடிக்க முடியவில்லை. வீட்டு எண், அடையாளம் (landmark) மற்றும் பின்கோடுடன் முழு முகவரியை அனுப்புங்கள்.',
  ),
  open_FUTURE_DELIVERY_REQUESTED: t(
    'You asked for a later delivery. Which day and time suits you: morning, afternoon or evening?',
    'Aapne baad mein delivery maangi thi. Kaunsa din aur time theek rahega: subah, dopahar ya shaam?',
    'आपने बाद में डिलीवरी माँगी थी। कौन सा दिन और समय ठीक रहेगा: सुबह, दोपहर या शाम?',
    'நீங்கள் பின்னர் டெலிவரி கேட்டீர்கள். எந்த நாள், எந்த நேரம் வசதி: காலை, மதியம் அல்லது மாலை?',
  ),
  open_CUSTOMER_REFUSED: t(
    'Our courier noted that you did not accept the parcel. Do you still want it? Tell us a day and time, or say cancel.',
    'Courier ne bataya ki aapne parcel nahi liya. Kya aapko abhi bhi chahiye? Din aur time batayein, ya cancel likhein.',
    'कूरियर ने बताया कि आपने पार्सल नहीं लिया। क्या आपको अब भी चाहिए? दिन और समय बताइए, या रद्द लिखिए।',
    'நீங்கள் பார்சலை ஏற்கவில்லை என்று கூரியர் தெரிவித்தார். இன்னும் வேண்டுமா? நாள், நேரம் சொல்லுங்கள், அல்லது ரத்து என்று எழுதுங்கள்.',
  ),
  open_COD_NOT_READY: t(
    'Cash was not ready for your order of ₹{amount}. You can pay online instead, or choose a day and time for us to come again.',
    '₹{amount} ke order ke liye cash ready nahi tha. Aap online pay kar sakte hain, ya dobara aane ka din aur time batayein.',
    '₹{amount} के ऑर्डर के लिए नकद तैयार नहीं था। आप ऑनलाइन भुगतान कर सकते हैं, या दोबारा आने का दिन और समय बताइए।',
    '₹{amount} ஆர்டருக்கு பணம் தயாராக இல்லை. ஆன்லைனில் செலுத்தலாம், அல்லது மீண்டும் வர நாள், நேரம் சொல்லுங்கள்.',
  ),
  open_REFUSED_NO_RETURN: t(
    'Our courier noted that you did not accept the parcel. When should we bring it again? Tell us a day and time.',
    'Courier ne bataya ki aapne parcel nahi liya. Dobara kab laayein? Din aur time batayein.',
    'कूरियर ने बताया कि आपने पार्सल नहीं लिया। दोबारा कब लाएँ? दिन और समय बताइए।',
    'நீங்கள் பார்சலை ஏற்கவில்லை என்று கூரியர் தெரிவித்தார். மீண்டும் எப்போது கொண்டு வரலாம்? நாள், நேரம் சொல்லுங்கள்.',
  ),
  open_COD_ONLY: t(
    'Cash was not ready for your order of ₹{amount}. Please choose a day and time for us to come again.',
    '₹{amount} ke order ke liye cash ready nahi tha. Dobara aane ka din aur time batayein.',
    '₹{amount} के ऑर्डर के लिए नकद तैयार नहीं था। दोबारा आने का दिन और समय बताइए।',
    '₹{amount} ஆர்டருக்கு பணம் தயாராக இல்லை. மீண்டும் வர நாள், நேரம் சொல்லுங்கள்.',
  ),
  confirm_reattempt: t(
    'Deliver on {date} in the {slot}. Is that correct? (yes/no)',
    '{date} ko {slot} mein delivery karein. Sahi hai? (haan/nahi)',
    '{date} को {slot} में डिलीवरी करें। सही है? (हाँ/नहीं)',
    '{date} {slot} டெலிவரி செய்யலாமா? சரியா? (ஆம்/இல்லை)',
  ),
  confirm_address: t(
    'New address: {address}. Is that correct? (yes/no)',
    'Naya address: {address}. Sahi hai? (haan/nahi)',
    'नया पता: {address}। सही है? (हाँ/नहीं)',
    'புதிய முகவரி: {address}. சரியா? (ஆம்/இல்லை)',
  ),
  confirm_prepaid: t(
    'We will switch this order to online payment and a payment link will be sent to you. Shall we? (yes/no)',
    'Is order ko online payment pe switch karenge aur payment link bheja jayega. Kar dein? (haan/nahi)',
    'हम इस ऑर्डर को ऑनलाइन भुगतान में बदलेंगे और आपको भुगतान लिंक भेजा जाएगा। कर दें? (हाँ/नहीं)',
    'இந்த ஆர்டரை ஆன்லைன் பேமெண்ட்டுக்கு மாற்றுவோம்; பேமெண்ட் லிங்க் அனுப்பப்படும். செய்யலாமா? (ஆம்/இல்லை)',
  ),
  confirm_rto: t(
    'You do not want this parcel and it will be sent back. Please confirm. (yes/no)',
    'Aapko parcel nahi chahiye aur yeh wapas bhej diya jayega. Confirm karein? (haan/nahi)',
    'आपको पार्सल नहीं चाहिए और इसे वापस भेज दिया जाएगा। पक्का करें? (हाँ/नहीं)',
    'இந்த பார்சல் வேண்டாம்; அது திருப்பி அனுப்பப்படும். உறுதி செய்யுங்கள். (ஆம்/இல்லை)',
  ),
  done_reattempt: t(
    'Done. Your delivery is booked for {date}, {slot}.',
    'Ho gaya. Delivery {date}, {slot} ke liye book ho gayi.',
    'हो गया। आपकी डिलीवरी {date}, {slot} के लिए तय हो गई है।',
    'முடிந்தது. உங்கள் டெலிவரி {date}, {slot} பதிவு செய்யப்பட்டது.',
  ),
  done_address: t(
    'Done. Your address has been updated.',
    'Ho gaya. Aapka address update ho gaya.',
    'हो गया। आपका पता बदल दिया गया है।',
    'முடிந்தது. உங்கள் முகவரி புதுப்பிக்கப்பட்டது.',
  ),
  done_prepaid: t(
    'Done. The order is now set to online payment. Please pay using the link you receive.',
    'Ho gaya. Order ab online payment pe hai. Jo link aaye usse pay karein.',
    'हो गया। ऑर्डर अब ऑनलाइन भुगतान पर है। मिलने वाले लिंक से भुगतान करें।',
    'முடிந்தது. ஆர்டர் ஆன்லைன் பேமெண்ட்டுக்கு மாற்றப்பட்டது. வரும் லிங்க் மூலம் செலுத்துங்கள்.',
  ),
  done_rto: t(
    'Understood. The parcel will be returned. Thank you.',
    'Theek hai. Parcel wapas bhej diya jayega. Dhanyavaad.',
    'ठीक है। पार्सल वापस भेज दिया जाएगा। धन्यवाद।',
    'சரி. பார்சல் திருப்பி அனுப்பப்படும். நன்றி.',
  ),
  write_pending: t(
    'We have noted your choice but our delivery system has not confirmed it yet. We will keep trying and message you once it is confirmed.',
    'Aapki choice note kar li hai, par delivery system ne abhi confirm nahi kiya. Confirm hote hi message karenge.',
    'आपकी पसंद नोट कर ली है, पर डिलीवरी सिस्टम ने अभी पुष्टि नहीं की है। पुष्टि होते ही बताएँगे।',
    'உங்கள் தேர்வைக் குறித்துக்கொண்டோம்; டெலிவரி அமைப்பு இன்னும் உறுதி செய்யவில்லை. உறுதியானதும் தெரிவிப்போம்.',
  ),
  write_failed: t(
    'We could not record that in our delivery system. Our team will contact you.',
    'Yeh system mein record nahi ho paaya. Hamari team aapse sampark karegi.',
    'यह सिस्टम में दर्ज नहीं हो पाया। हमारी टीम आपसे संपर्क करेगी।',
    'இதைப் பதிவு செய்ய முடியவில்லை. எங்கள் குழு உங்களைத் தொடர்பு கொள்ளும்.',
  ),
  date_sunday: t(
    'We do not deliver on Sundays. Please pick another day: {dates}.',
    'Sunday ko delivery nahi hoti. Koi aur din chunein: {dates}.',
    'रविवार को डिलीवरी नहीं होती। कोई और दिन चुनें: {dates}।',
    'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. வேறு நாள் சொல்லுங்கள்: {dates}.',
  ),
  slot_over: t(
    'That time has already passed today. Please choose a later time or another day: {dates}.',
    'Aaj ka woh time nikal chuka hai. Baad ka time ya koi aur din chunein: {dates}.',
    'आज का वह समय निकल चुका है। बाद का समय या कोई और दिन चुनें: {dates}।',
    'இன்று அந்த நேரம் முடிந்துவிட்டது. பிந்தைய நேரம் அல்லது வேறு நாள் சொல்லுங்கள்: {dates}.',
  ),
  date_range: t(
    'We can only deliver within the next 3 days. Please pick one of: {dates}.',
    'Hum sirf agle 3 din mein delivery kar sakte hain. Inmein se chunein: {dates}.',
    'हम केवल अगले 3 दिनों में डिलीवरी कर सकते हैं। इनमें से चुनें: {dates}।',
    'அடுத்த 3 நாட்களுக்குள் மட்டுமே டெலிவரி செய்ய முடியும். தேர்வு செய்யுங்கள்: {dates}.',
  ),
  ask_day: t(
    'Which day should we come? {dates}',
    'Kis din aayein? {dates}',
    'किस दिन आएँ? {dates}',
    'எந்த நாள் வரலாம்? {dates}',
  ),
  ask_slot: t(
    'What time on {date}: morning, afternoon or evening?',
    '{date} ko kab: subah, dopahar ya shaam?',
    '{date} को कब: सुबह, दोपहर या शाम?',
    '{date} அன்று எப்போது: காலை, மதியம் அல்லது மாலை?',
  ),
  ask_address: t(
    'Please send the full address with house number and street.',
    'Ghar number aur gali ke saath poora address bhejein.',
    'कृपया मकान नंबर और गली के साथ पूरा पता भेजें।',
    'வீட்டு எண், தெருவுடன் முழு முகவரியை அனுப்புங்கள்.',
  ),
  ask_landmark: t(
    'Please tell us a nearby landmark.',
    'Paas ka koi landmark batayein.',
    'पास का कोई लैंडमार्क बताइए।',
    'அருகிலுள்ள ஒரு அடையாளத்தைச் சொல்லுங்கள்.',
  ),
  ask_pincode: t(
    'Please send the 6-digit pincode.',
    '6 digit ka pincode bhejein.',
    '6 अंकों का पिनकोड भेजें।',
    '6 இலக்க பின்கோடை அனுப்புங்கள்.',
  ),
  bad_pincode: t(
    '{pin} is not a pincode we can deliver to. Please check and send the correct 6-digit pincode.',
    '{pin} pe hum delivery nahi kar sakte. Sahi 6 digit ka pincode bhejein.',
    '{pin} पर हम डिलीवरी नहीं कर सकते। कृपया सही 6 अंकों का पिनकोड भेजें।',
    '{pin} பின்கோடுக்கு டெலிவரி இல்லை. சரியான 6 இலக்க பின்கோடை அனுப்புங்கள்.',
  ),
  pincode_unchecked: t(
    'We could not check the pincode just now. Please send it again in a minute.',
    'Abhi pincode check nahi ho paaya. Ek minute baad dobara bhejein.',
    'अभी पिनकोड जाँचा नहीं जा सका। एक मिनट बाद दोबारा भेजें।',
    'இப்போது பின்கோடைச் சரிபார்க்க முடியவில்லை. ஒரு நிமிடம் கழித்து மீண்டும் அனுப்புங்கள்.',
  ),
  no_discount: t(
    'I cannot offer any discount or refund.',
    'Main koi discount ya refund nahi de sakta.',
    'मैं कोई छूट या रिफंड नहीं दे सकता।',
    'தள்ளுபடி அல்லது பணத்திருப்பம் வழங்க இயலாது.',
  ),
  offer_choice: t(
    'We can deliver the parcel again or return it. Which would you like?',
    'Hum dobara delivery kar sakte hain ya parcel wapas bhej sakte hain. Kya chahenge?',
    'हम दोबारा डिलीवरी कर सकते हैं या पार्सल वापस भेज सकते हैं। आप क्या चाहेंगे?',
    'மீண்டும் டெலிவரி செய்யலாம் அல்லது திருப்பி அனுப்பலாம். எது வேண்டும்?',
  ),
  answer_amount: t(
    'Your {brand} order amount is ₹{amount}.',
    'Aapke {brand} order ka amount ₹{amount} hai.',
    'आपके {brand} ऑर्डर की राशि ₹{amount} है।',
    'உங்கள் {brand} ஆர்டரின் தொகை ₹{amount}.',
  ),
  answer_where: t(
    'Your {brand} parcel is with our courier. We bring it on the day and time you confirm here.',
    'Aapka {brand} parcel hamare courier ke paas hai. Jo din aur time aap yahan confirm karein, tab laayenge.',
    'आपका {brand} पार्सल हमारे कूरियर के पास है। जो दिन और समय आप यहाँ पक्का करेंगे, तब लाएँगे।',
    'உங்கள் {brand} பார்சல் எங்கள் கூரியரிடம் உள்ளது. நீங்கள் இங்கே உறுதி செய்யும் நாள், நேரத்தில் கொண்டு வருவோம்.',
  ),
  answer_who: t(
    'We are Dellivery, the courier for your {brand} order.',
    'Hum Dellivery hain, aapke {brand} order ke courier.',
    'हम Dellivery हैं, आपके {brand} ऑर्डर के कूरियर।',
    'நாங்கள் Dellivery, உங்கள் {brand} ஆர்டரின் கூரியர்.',
  ),
  close_abuse: t(
    'Sorry for the trouble. We will stop here. You can reach our support team if you need help with this parcel.',
    'Takleef ke liye maafi. Hum yahin rukte hain. Parcel ke liye madad chahiye toh hamari support team se baat karein.',
    'असुविधा के लिए क्षमा करें। हम यहीं रुकते हैं। पार्सल में मदद चाहिए तो हमारी सपोर्ट टीम से संपर्क करें।',
    'சிரமத்திற்கு வருந்துகிறோம். இத்துடன் நிறுத்துகிறோம். பார்சல் தொடர்பாக உதவி தேவையெனில் எங்கள் ஆதரவுக் குழுவைத் தொடர்பு கொள்ளுங்கள்.',
  ),
  redirect: t(
    'I can only help with this delivery.',
    'Main sirf is delivery mein madad kar sakta hoon.',
    'मैं केवल इस डिलीवरी में मदद कर सकता हूँ।',
    'இந்த டெலிவரி தொடர்பாக மட்டுமே உதவ முடியும்.',
  ),
  clarify: t(
    'Sorry, I did not understand.',
    'Maaf kijiye, samajh nahi aaya.',
    'माफ़ कीजिए, समझ नहीं आया।',
    'மன்னிக்கவும், புரியவில்லை.',
  ),
  handoff: t(
    'Our team will contact you about this parcel.',
    'Is parcel ke liye hamari team aapse sampark karegi.',
    'इस पार्सल के लिए हमारी टीम आपसे संपर्क करेगी।',
    'இந்த பார்சல் குறித்து எங்கள் குழு உங்களைத் தொடர்பு கொள்ளும்.',
  ),
  not_allowed: t(
    'That option is not available for this order. Our team will contact you.',
    'Is order ke liye yeh option nahi hai. Hamari team sampark karegi.',
    'इस ऑर्डर के लिए यह विकल्प उपलब्ध नहीं है। हमारी टीम संपर्क करेगी।',
    'இந்த ஆர்டருக்கு இந்த வசதி இல்லை. எங்கள் குழு தொடர்பு கொள்ளும்.',
  ),
  already_done: t(
    'Your request for this parcel is already recorded. Our team can help with anything else.',
    'Is parcel ki request record ho chuki hai. Aur kuch ho toh hamari team madad karegi.',
    'इस पार्सल का अनुरोध दर्ज हो चुका है। और कुछ हो तो हमारी टीम मदद करेगी।',
    'இந்த பார்சலுக்கான கோரிக்கை ஏற்கனவே பதிவாகியுள்ளது. மற்ற உதவிக்கு எங்கள் குழு உள்ளது.',
  ),
  opted_out: t(
    'You will not receive any more messages from us.',
    'Ab aapko hamari taraf se koi message nahi aayega.',
    'अब आपको हमारी ओर से कोई संदेश नहीं भेजा जाएगा।',
    'இனி எங்களிடமிருந்து எந்தச் செய்தியும் வராது.',
  ),
  reminder: t(
    'Just a reminder: your parcel is waiting. Reply here to arrange delivery, or STOP to opt out.',
    'Yaad dila dein: aapka parcel ruka hua hai. Delivery ke liye yahan reply karein, ya STOP likhein.',
    'याद दिला दें: आपका पार्सल रुका हुआ है। डिलीवरी के लिए यहाँ जवाब दें, या STOP लिखें।',
    'நினைவூட்டல்: உங்கள் பார்சல் காத்திருக்கிறது. டெலிவரிக்கு பதிலளிக்கவும், அல்லது STOP என அனுப்பவும்.',
  ),
  language_hint: t(
    'You can reply in {languages}. Reply STOP to opt out.',
    'Aap {languages} mein reply kar sakte hain. Band karne ke liye STOP likhein.',
    'आप {languages} में जवाब दे सकते हैं। बंद करने के लिए STOP लिखें।',
    'பதிலளிக்கக்கூடிய மொழிகள்: {languages}. நிறுத்த STOP என அனுப்பவும்.',
  ),
} satisfies Record<string, Table>;

export type ReplyKey = keyof typeof TEXT;

export function say(key: ReplyKey, language: Language, vars: Record<string, string | number> = {}): string {
  return TEXT[key][language].replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
}
const LANGUAGE_NAMES: Table = t('English', 'Hinglish', 'हिंदी', 'தமிழ்');
export const languageHint = (language: Language, offered: Language[]) =>
  say('language_hint', language, { languages: offered.map((code) => LANGUAGE_NAMES[code]).join(', ') });
export const slotWord = (slot: Slot, language: Language) => SLOT_WORDS[slot][language];
export const dayLabel = (date: string, language: Language) => prettyDate(date, LOCALE[language]);
