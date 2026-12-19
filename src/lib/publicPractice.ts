import { Question, QuestionOptionKey } from '../types/quiz';

export const PUBLIC_PRACTICE_ID_PREFIX = 'pub-';

/**
 * Public Practice-Only Curriculum (Phase 34 / 34b)
 * Exactly 30 original MCQs (5 per subject across 6 subjects)
 * in natural Devanagari Hindi and English (with Hindi explanations) for Indian exam aspirants.
 * Strictly for independent self-practice; never mixed into PYQs, wrong-answer revisions,
 * official exams, scorecards, analytics, or leaderboard rankings.
 *
 * Subject breakdown:
 * 1. गणित (Mathematics) - 5 questions
 * 2. तर्कशक्ति (Reasoning) - 5 questions
 * 3. सामान्य विज्ञान (General Science) - 5 questions
 * 4. हिंदी व्याकरण (Hindi Grammar) - 5 questions
 * 5. English Grammar - 5 questions
 * 6. कंप्यूटर ज्ञान (Computer Knowledge) - 5 questions
 */
export const PUBLIC_PRACTICE_QUESTIONS: readonly Question[] = [
  // --- गणित (Mathematics) ---
  {
    id: 'pub-math-1',
    statement: 'यदि किसी वस्तु का क्रय मूल्य 800 रुपये है तथा उसे 20% लाभ पर बेचा जाता है, तो उसका विक्रय मूल्य ज्ञात कीजिए।',
    statementHindi: 'If the cost price of an article is Rs. 800 and it is sold at a 20% profit, find its selling price.',
    options: {
      A: '880 रुपये',
      B: '920 रुपये',
      C: '960 रुपये',
      D: '1000 रुपये'
    },
    correctAnswer: 'C',
    explanation: 'विक्रय मूल्य = क्रय मूल्य × (100 + लाभ%) / 100 = 800 × (120 / 100) = 960 रुपये।',
    subject: 'गणित',
    topic: 'लाभ और हानि',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-math-2',
    statement: 'प्रथम 5 अभाज्य संख्याओं (Prime Numbers) का औसत कितना है?',
    statementHindi: 'What is the average of the first 5 prime numbers?',
    options: {
      A: '5.4',
      B: '5.8',
      C: '6.2',
      D: '5.6'
    },
    correctAnswer: 'D',
    explanation: 'प्रथम 5 अभाज्य संख्याएँ 2, 3, 5, 7 और 11 हैं। इनका योग = 2 + 3 + 5 + 7 + 11 = 28। औसत = 28 / 5 = 5.6।',
    subject: 'गणित',
    topic: 'संख्या पद्धति',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-math-3',
    statement: 'यदि x + 1/x = 5 हो, तो x² + 1/x² का मान क्या होगा?',
    statementHindi: 'If x + 1/x = 5, find the value of x² + 1/x².',
    options: {
      A: '21',
      B: '23',
      C: '25',
      D: '27'
    },
    correctAnswer: 'B',
    explanation: '(x + 1/x)² = x² + 1/x² + 2। दोनों पक्षों का वर्ग करने पर: 5² = x² + 1/x² + 2 ⇒ x² + 1/x² = 25 − 2 = 23।',
    subject: 'गणित',
    topic: 'बीजगणित',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-math-4',
    statement: 'एक धनराशि साधारण ब्याज की किस वार्षिक दर से 5 वर्षों में अपने से दोगुनी हो जाएगी?',
    statementHindi: 'At what annual rate of simple interest will a sum double itself in 5 years?',
    options: {
      A: '20%',
      B: '15%',
      C: '25%',
      D: '10%'
    },
    correctAnswer: 'A',
    explanation: 'माना मूलधन = P और मिश्रधन = 2P, तो साधारण ब्याज (SI) = P। दर = (SI × 100) / (P × समय) = (P × 100) / (P × 5) = 20% वार्षिक।',
    subject: 'गणित',
    topic: 'साधारण ब्याज',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-math-5',
    statement: 'एक टंकी को पाइप A 12 घंटे में तथा पाइप B 15 घंटे में भर सकता है। दोनों मिलकर इसे कितने समय में भरेंगे?',
    statementHindi: 'Pipe A can fill a tank in 12 hours and pipe B in 15 hours. Working together, how long will they take to fill it?',
    options: {
      A: '6 घंटे 20 मिनट',
      B: '7 घंटे',
      C: '6 घंटे 40 मिनट',
      D: '5 घंटे 45 मिनट'
    },
    correctAnswer: 'C',
    explanation: 'A का 1 घंटे का काम = 1/12 तथा B का = 1/15। दोनों का 1 घंटे का काम = 1/12 + 1/15 = 9/60 = 3/20। कुल समय = 20/3 घंटे = 6 घंटे 40 मिनट।',
    subject: 'गणित',
    topic: 'समय और कार्य',
    difficulty: 'Medium',
    marks: 1
  },

  // --- तर्कशक्ति (Reasoning) ---
  {
    id: 'pub-reasoning-1',
    statement: 'दी गई श्रृंखला में अगला पद ज्ञात कीजिए: 2, 6, 12, 20, 30, ?',
    statementHindi: 'Find the next term in the series: 2, 6, 12, 20, 30, ?',
    options: {
      A: '40',
      B: '44',
      C: '48',
      D: '42'
    },
    correctAnswer: 'D',
    explanation: 'क्रमागत पदों का अंतर क्रमशः +4, +6, +8 और +10 है। अगला अंतर +12 होगा, इसलिए 30 + 12 = 42।',
    subject: 'तर्कशक्ति',
    topic: 'संख्या श्रृंखला',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-reasoning-2',
    statement: "यदि किसी सांकेतिक भाषा में 'PENCIL' को 'QFODJM' लिखा जाता है, तो उसी भाषा में 'PAPER' को क्या लिखा जाएगा?",
    statementHindi: "If 'PENCIL' is coded as 'QFODJM' in a certain code language, how is 'PAPER' coded in that language?",
    options: {
      A: 'QBQFS',
      B: 'QBODS',
      C: 'QBPFQ',
      D: 'RBSFT'
    },
    correctAnswer: 'A',
    explanation: 'PENCIL के प्रत्येक अक्षर में +1 जोड़ने पर QFODJM बनता है (P→Q, E→F, N→O, C→D, I→J, L→M)। इसी नियम से PAPER के प्रत्येक अक्षर में +1 जोड़ने पर P→Q, A→B, P→Q, E→F, R→S से QBQFS बनता है।',
    subject: 'तर्कशक्ति',
    topic: 'कोडिंग-डिकोडिंग',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-reasoning-3',
    statement: 'एक व्यक्ति उत्तर दिशा की ओर 10 किमी चलता है, फिर बाएँ मुड़कर 6 किमी चलता है, और फिर बाएँ मुड़कर 10 किमी चलता है। अब वह अपने शुरुआती बिंदु से किस दिशा और कितनी दूरी पर है?',
    statementHindi: 'A man walks 10 km North, turns left and walks 6 km, then turns left and walks 10 km. In which direction and how far is he from his starting point?',
    options: {
      A: '6 किमी पूर्व',
      B: '6 किमी पश्चिम',
      C: '16 किमी उत्तर',
      D: '4 किमी दक्षिण'
    },
    correctAnswer: 'B',
    explanation: 'वह उत्तर में 10 किमी जाकर बाएँ (पश्चिम) मुड़ा और 6 किमी चला, फिर बाएँ (दक्षिण) मुड़कर 10 किमी चला, जिससे वह शुरुआती बिंदु की पश्चिम-पूर्व रेखा पर आ गया। अतः वह प्रारंभिक बिंदु से 6 किमी पश्चिम दिशा में है।',
    subject: 'तर्कशक्ति',
    topic: 'दिशा परीक्षण',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-reasoning-4',
    statement: 'कथन: सभी गुलाब फूल हैं। सभी फूल पौधे हैं। निष्कर्ष: I. सभी गुलाब पौधे हैं। II. सभी पौधे गुलाब हैं।',
    statementHindi: 'Statements: All roses are flowers. All flowers are plants. Conclusions: I. All roses are plants. II. All plants are roses.',
    options: {
      A: 'दोनों निष्कर्ष I और II अनुसरण करते हैं',
      B: 'केवल निष्कर्ष II अनुसरण करता है',
      C: 'केवल निष्कर्ष I अनुसरण करता है',
      D: 'न तो निष्कर्ष I और न ही II अनुसरण करता है'
    },
    correctAnswer: 'C',
    explanation: 'चूँकि सभी गुलाब फूलों के समूह में आते हैं और सभी फूल पौधों के समूह में आते हैं, इसलिए सभी गुलाब निश्चित रूप से पौधे हैं (निष्कर्ष I सही है)। इसके विपरीत सभी पौधों का गुलाब होना आवश्यक नहीं है (निष्कर्ष II अनुसरण नहीं करता)।',
    subject: 'तर्कशक्ति',
    topic: 'तार्किक निष्कर्ष (Syllogism)',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-reasoning-5',
    statement: "यदि 'A' का अर्थ '+', 'B' का अर्थ '-' और 'C' का अर्थ '×' हो, तो (10 C 5) A (20 B 10) का मान क्या होगा?",
    statementHindi: "If 'A' means '+', 'B' means '-', and 'C' means '×', evaluate (10 C 5) A (20 B 10).",
    options: {
      A: '50',
      B: '70',
      C: '40',
      D: '60'
    },
    correctAnswer: 'D',
    explanation: 'चिन्ह बदलने पर व्यंजक: (10 × 5) + (20 − 10) = 50 + 10 = 60।',
    subject: 'तर्कशक्ति',
    topic: 'गणितीय संक्रियाएं',
    difficulty: 'Easy',
    marks: 1
  },

  // --- सामान्य विज्ञान (General Science) ---
  {
    id: 'pub-science-1',
    statement: 'मानव शरीर की सबसे बड़ी ग्रंथि (Gland) कौन सी है?',
    statementHindi: 'Which is the largest gland in the human body?',
    options: {
      A: 'यकृत (Liver)',
      B: 'अग्न्याशय (Pancreas)',
      C: 'थाइरॉइड (Thyroid)',
      D: 'पीयूष ग्रंथि (Pituitary)'
    },
    correctAnswer: 'A',
    explanation: 'यकृत (Liver) मानव शरीर की सबसे बड़ी आंतरिक ग्रंथि है, जो पित्त रस का स्राव करती है।',
    subject: 'सामान्य विज्ञान',
    topic: 'मानव शरीर रचना',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-science-2',
    statement: 'विटामिन सी (Ascorbic Acid) की कमी से कौन सा रोग होता है?',
    statementHindi: 'Deficiency of Vitamin C (ascorbic acid) causes which disease?',
    options: {
      A: 'बेरी-बेरी',
      B: 'रिकेट्स',
      C: 'रतौंधी',
      D: 'स्कर्वी (Scurvy)'
    },
    correctAnswer: 'D',
    explanation: 'विटामिन सी की कमी से स्कर्वी रोग होता है, जिसमें मसूड़ों से खून आना प्रमुख लक्षण है। खट्टे फल इसके मुख्य स्रोत हैं।',
    subject: 'सामान्य विज्ञान',
    topic: 'पोषण और विटामिन',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-science-3',
    statement: 'लोहे में जंग (Rust) लगना किस प्रकार की रासायनिक प्रक्रिया है?',
    statementHindi: 'Rusting of iron is which type of chemical process?',
    options: {
      A: 'अपचयन (Reduction)',
      B: 'उदासीनीकरण (Neutralization)',
      C: 'ऑक्सीकरण (Oxidation)',
      D: 'वाष्पीकरण (Evaporation)'
    },
    correctAnswer: 'C',
    explanation: 'वायु की ऑक्सीजन और नमी के संपर्क में आकर लोहे से आयरन ऑक्साइड बनने की प्रक्रिया ऑक्सीकरण (Oxidation) कहलाती है।',
    subject: 'सामान्य विज्ञान',
    topic: 'रासायनिक अभिक्रियाएं',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-science-4',
    statement: 'ध्वनि की चाल सबसे अधिक किस माध्यम में होती है?',
    statementHindi: 'In which medium is the speed of sound the highest?',
    options: {
      A: 'निर्वात (Vacuum)',
      B: 'इस्पात / ठोस (Steel / Solid)',
      C: 'वायु (Air)',
      D: 'जल (Water)'
    },
    correctAnswer: 'B',
    explanation: 'ध्वनि की चाल सबसे अधिक ठोस माध्यमों (जैसे इस्पात) में होती है क्योंकि ठोसों के कण पास-पास होते हैं और प्रत्यास्थता अधिक होती है। निर्वात में ध्वनि गमन नहीं करती।',
    subject: 'सामान्य विज्ञान',
    topic: 'भौतिकी - ध्वनि',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-science-5',
    statement: 'प्रकाश संश्लेषण (Photosynthesis) के दौरान कौन सी गैस बाहर निकलती है?',
    statementHindi: 'Which gas is released during photosynthesis?',
    options: {
      A: 'ऑक्सीजन',
      B: 'कार्बन डाइऑक्साइड',
      C: 'नाइट्रोजन',
      D: 'हाइड्रोजन'
    },
    correctAnswer: 'A',
    explanation: 'पौधे सूर्य के प्रकाश और क्लोरोफिल की उपस्थिति में कार्बन डाइऑक्साइड व जल से भोजन बनाते हैं तथा उपोत्पाद के रूप में ऑक्सीजन गैस छोड़ते हैं।',
    subject: 'सामान्य विज्ञान',
    topic: 'पादप विज्ञान',
    difficulty: 'Easy',
    marks: 1
  },

  // --- हिंदी व्याकरण (Hindi Grammar) ---
  {
    id: 'pub-hindi-1',
    statement: '‘स्वागत’ शब्द में कौन सी संधि है?',
    options: {
      A: 'गुण संधि',
      B: 'वृद्धि संधि',
      C: 'दीर्घ संधि',
      D: 'यण संधि'
    },
    correctAnswer: 'D',
    explanation: 'स्वागत का संधि-विच्छेद "सु + आगत" होता है। यहाँ उ और आ मिलकर "व" बनाते हैं, जो यण संधि का नियम है।',
    subject: 'हिंदी व्याकरण',
    topic: 'संधि',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-hindi-2',
    statement: '‘जो सब कुछ जानता हो’ वाक्यांश के लिए एक उपयुक्त शब्द क्या है?',
    options: {
      A: 'अल्पज्ञ',
      B: 'विद्वान',
      C: 'सर्वज्ञ',
      D: 'ज्ञानी'
    },
    correctAnswer: 'C',
    explanation: 'जो सब कुछ जानता हो उसे "सर्वज्ञ" कहते हैं। जो थोड़ा जानता हो उसे "अल्पज्ञ" कहते हैं।',
    subject: 'हिंदी व्याकरण',
    topic: 'अनेक शब्दों के लिए एक शब्द',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-hindi-3',
    statement: 'निम्नलिखित में से कौन सा शब्द तत्सम है?',
    options: {
      A: 'अग्नि',
      B: 'आग',
      C: 'सूरज',
      D: 'दूध'
    },
    correctAnswer: 'A',
    explanation: '"अग्नि" संस्कृत से बिना बदले आया तत्सम शब्द है, जिसका तद्भव रूप "आग" है। सूरज का तत्सम "सूर्य" और दूध का "दुग्ध" होता है।',
    subject: 'हिंदी व्याकरण',
    topic: 'तत्सम-तद्भव',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-hindi-4',
    statement: '‘कमल’ का पर्यायवाची शब्द निम्नलिखित में से कौन सा है?',
    options: {
      A: 'नीरद',
      B: 'वारिधि',
      C: 'जलधि',
      D: 'पंकज'
    },
    correctAnswer: 'D',
    explanation: '"पंकज" (पंक + ज = कीचड़ में उत्पन्न) कमल का पर्यायवाची है। नीरद बादल का तथा वारिधि और जलधि समुद्र के पर्यायवाची हैं।',
    subject: 'हिंदी व्याकरण',
    topic: 'पर्यायवाची',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-hindi-5',
    statement: '‘मोहन ने पत्र लिखा।’ इस वाक्य में ‘मोहन ने’ में कौन सा कारक है?',
    options: {
      A: 'कर्म कारक',
      B: 'कर्ता कारक',
      C: 'करण कारक',
      D: 'अपादान कारक'
    },
    correctAnswer: 'B',
    explanation: 'यहाँ क्रिया को करने वाला (कर्ता) मोहन है और "ने" कर्ता कारक का विभक्ति चिन्ह है। इसलिए "मोहन ने" में कर्ता कारक है।',
    subject: 'हिंदी व्याकरण',
    topic: 'कारक',
    difficulty: 'Medium',
    marks: 1
  },

  // --- English Grammar ---
  {
    id: 'pub-english-1',
    statement: 'Choose the correct passive voice: "She is writing a letter."',
    statementHindi: 'सही कर्मवाच्य (Passive Voice) चुनें: "She is writing a letter."',
    options: {
      A: 'A letter was written by her.',
      B: 'A letter has been written by her.',
      C: 'A letter is being written by her.',
      D: 'A letter is written by her.'
    },
    correctAnswer: 'C',
    explanation: 'Present Continuous Tense (is/am/are + V-ing) को Passive Voice में बदलते समय is/am/are + being + V3 का प्रयोग किया जाता है। इसलिए सही वाक्य "A letter is being written by her." होगा।',
    subject: 'English Grammar',
    topic: 'Active and Passive Voice',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-english-2',
    statement: 'Fill in the blank with a suitable article: "He is ___ honorable man."',
    statementHindi: 'उचित आर्टिकल चुनें: "He is ___ honorable man."',
    options: {
      A: 'an',
      B: 'a',
      C: 'the',
      D: 'no article'
    },
    correctAnswer: 'A',
    explanation: '"Honorable" में अक्षर "h" मौन (silent) होता है और इसका उच्चारण स्वर ध्वनि (ऑनरेबल) से शुरू होता है, इसलिए इसके पहले "an" का प्रयोग होता है।',
    subject: 'English Grammar',
    topic: 'Articles',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-english-3',
    statement: 'Select the correct indirect speech: He said to me, "Where are you going?"',
    statementHindi: 'सही अप्रत्यक्ष कथन (Indirect Speech) चुनें: He said to me, "Where are you going?"',
    options: {
      A: 'He asked me where I am going.',
      B: 'He asked me where I was going.',
      C: 'He asked me where were you going.',
      D: 'He told me where you are going.'
    },
    correctAnswer: 'B',
    explanation: 'प्रश्नवाचक वाक्य को Indirect Speech में बदलते समय "said to" को "asked" में बदलते हैं, WH-शब्द को संयोजक के रूप में रखते हैं, कर्ता को क्रिया से पहले लाते हैं और Present Continuous को Past Continuous ("was going") में बदलते हैं।',
    subject: 'English Grammar',
    topic: 'Direct and Indirect Speech',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-english-4',
    statement: 'Choose the correct antonym of the adjective "brave":',
    statementHindi: 'विशेषण "brave" का सही विलोम (Antonym) चुनें:',
    options: {
      A: 'bold',
      B: 'fearless',
      C: 'courageous',
      D: 'cowardly'
    },
    correctAnswer: 'D',
    explanation: 'विशेषण "brave" का अर्थ बहादुर या साहसी होता है। इसका सही विलोम विशेषण "cowardly" (कायर) है। "Bold", "fearless" और "courageous" इसके समानार्थी शब्द हैं।',
    subject: 'English Grammar',
    topic: 'Synonyms and Antonyms',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-english-5',
    statement: 'Fill in the blank with the correct preposition: "She has lived here ___ 2018."',
    statementHindi: 'रिक्त स्थान भरने के लिए सही पूर्वसर्ग (Preposition) चुनें: "She has lived here ___ 2018."',
    options: {
      A: 'for',
      B: 'during',
      C: 'since',
      D: 'from'
    },
    correctAnswer: 'C',
    explanation: 'Present Perfect Tense में किसी निश्चित प्रारंभिक समय-बिंदु (जैसे 2018) को दर्शाने के लिए "since" का प्रयोग होता है। "For" का प्रयोग समय-अवधि के लिए किया जाता है।',
    subject: 'English Grammar',
    topic: 'Prepositions',
    difficulty: 'Easy',
    marks: 1
  },

  // --- कंप्यूटर ज्ञान (Computer Knowledge) ---
  {
    id: 'pub-computer-1',
    statement: 'कंप्यूटर का मस्तिष्क (Brain of Computer) किसे कहा जाता है?',
    statementHindi: 'Which component is known as the brain of the computer?',
    options: {
      A: 'RAM',
      B: 'CPU',
      C: 'Hard Disk',
      D: 'Monitor'
    },
    correctAnswer: 'B',
    explanation: 'CPU (Central Processing Unit) को कंप्यूटर का मस्तिष्क कहा जाता है, क्योंकि यह सभी गणनाएँ और निर्देश निष्पादित करता है।',
    subject: 'कंप्यूटर ज्ञान',
    topic: 'कंप्यूटर मूल बातें',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-computer-2',
    statement: '1 किबिबाइट (1 KiB) में ठीक कितने बाइट्स होते हैं?',
    statementHindi: 'Exactly how many bytes are in 1 kibibyte (1 KiB)?',
    options: {
      A: '1024 Bytes',
      B: '1000 Bytes',
      C: '512 Bytes',
      D: '2048 Bytes'
    },
    correctAnswer: 'A',
    explanation: 'IEC द्विआधारी (binary) मानक के अनुसार 1 किबिबाइट (1 KiB) = 2¹⁰ बाइट्स = ठीक 1024 बाइट्स होते हैं। इसके विपरीत दशमलव (SI) मानक में 1 किलोबाइट (1 kB) = 1000 बाइट्स होता है।',
    subject: 'कंप्यूटर ज्ञान',
    topic: 'मेमोरी और डेटा इकाइयां',
    difficulty: 'Medium',
    marks: 1
  },
  {
    id: 'pub-computer-3',
    statement: 'इंटरनेट पर किसी वेबसाइट को देखने के लिए किस सॉफ्टवेयर का उपयोग किया जाता है?',
    statementHindi: 'Which software is used to view websites on the internet?',
    options: {
      A: 'Operating System',
      B: 'Web Browser',
      C: 'Compiler',
      D: 'Antivirus'
    },
    correctAnswer: 'B',
    explanation: 'वेबसाइटों को देखने और नेविगेट करने के लिए वेब ब्राउज़र (जैसे Chrome, Firefox, Edge) का उपयोग किया जाता है।',
    subject: 'कंप्यूटर ज्ञान',
    topic: 'इंटरनेट और वेब',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-computer-4',
    statement: 'निम्नलिखित में से कौन सा एक ऑपरेटिंग सिस्टम (Operating System) नहीं है?',
    statementHindi: 'Which of the following is NOT an operating system?',
    options: {
      A: 'MS Word',
      B: 'Linux',
      C: 'Windows',
      D: 'macOS'
    },
    correctAnswer: 'A',
    explanation: 'MS Word एक एप्लीकेशन सॉफ्टवेयर (वर्ड प्रोसेसर) है, जबकि Linux, Windows और macOS ऑपरेटिंग सिस्टम हैं।',
    subject: 'कंप्यूटर ज्ञान',
    topic: 'ऑपरेटिंग सिस्टम',
    difficulty: 'Easy',
    marks: 1
  },
  {
    id: 'pub-computer-5',
    statement: 'कंप्यूटर में स्थायी मेमोरी (Non-volatile Memory) के रूप में किसे जाना जाता है?',
    statementHindi: 'Which of the following is known as non-volatile memory in a computer?',
    options: {
      A: 'RAM',
      B: 'ROM',
      C: 'Cache',
      D: 'Registers'
    },
    correctAnswer: 'B',
    explanation: 'ROM (Read Only Memory) एक स्थायी (non-volatile) मेमोरी है, जिसमें डेटा बिजली बंद होने पर भी सुरक्षित रहता है। RAM, Cache और Registers अस्थायी (volatile) होती हैं।',
    subject: 'कंप्यूटर ज्ञान',
    topic: 'कंप्यूटर मेमोरी',
    difficulty: 'Medium',
    marks: 1
  }
] as const;

const PUBLIC_PRACTICE_IDS = new Set<string>(PUBLIC_PRACTICE_QUESTIONS.map(q => q.id));

export function isPublicPracticeQuestion(
  questionOrId: string | Pick<Question, 'id'> | null | undefined
): boolean {
  if (!questionOrId) return false;
  const id = typeof questionOrId === 'string' ? questionOrId : questionOrId.id;
  return typeof id === 'string' && PUBLIC_PRACTICE_IDS.has(id);
}

export function getPublicPracticeQuestions(): Question[] {
  return [...PUBLIC_PRACTICE_QUESTIONS];
}

/**
 * Pure merge helper combining an already-filtered authorized practice pool
 * with the independent public self-practice curriculum.
 *
 * Collision safety: canonical public practice IDs are reserved so colliding
 * records in the authorized input can never overwrite public items or expose
 * private content under a public slot. Inputs are never mutated.
 */
export function mergeAuthorizedAndPublicPracticeQuestions(
  authorizedQuestions: readonly Question[],
  publicQuestions: readonly Question[] = PUBLIC_PRACTICE_QUESTIONS
): Question[] {
  const publicIds = new Set<string>();
  const uniquePublic: Question[] = [];

  for (const q of publicQuestions) {
    if (!q?.id || publicIds.has(q.id)) continue;
    publicIds.add(q.id);
    uniquePublic.push(q);
  }

  const seenAuthorizedIds = new Set<string>();
  const uniqueAuthorized: Question[] = [];

  for (const q of authorizedQuestions) {
    if (!q?.id || publicIds.has(q.id) || seenAuthorizedIds.has(q.id)) continue;
    seenAuthorizedIds.add(q.id);
    uniqueAuthorized.push(q);
  }

  return [...uniqueAuthorized, ...uniquePublic];
}

export function getPublicPracticeSubjects(): string[] {
  const subjects = new Set<string>();
  PUBLIC_PRACTICE_QUESTIONS.forEach(q => {
    if (q.subject?.trim()) {
      subjects.add(q.subject.trim());
    }
  });
  return ['All', ...Array.from(subjects)];
}

export function getPublicPracticeTopics(subject?: string): string[] {
  const topics = new Set<string>();
  PUBLIC_PRACTICE_QUESTIONS.forEach(q => {
    if (!subject || subject === 'All' || q.subject?.trim() === subject) {
      if (q.topic?.trim()) {
        topics.add(q.topic.trim());
      }
    }
  });
  return ['All', ...Array.from(topics)];
}

export function filterPublicPracticeQuestions(subject?: string, topic?: string): Question[] {
  return PUBLIC_PRACTICE_QUESTIONS.filter(q => {
    const matchSubject = !subject || subject === 'All' || q.subject?.trim() === subject;
    const matchTopic = !topic || topic === 'All' || q.topic?.trim() === topic;
    return matchSubject && matchTopic;
  });
}

export type PracticeDrillVerdictStatus = 'idle' | 'correct' | 'incorrect' | 'unavailable';

export interface PracticeDrillVerdict {
  status: PracticeDrillVerdictStatus;
  isChecked: boolean;
  selectedOption: QuestionOptionKey | null;
  correctOption: QuestionOptionKey | null;
  labelHindi: string;
  labelEnglish: string;
  fullLabel: string;
  detailText: string;
}

function normalizeValidOptionKey(value: unknown): QuestionOptionKey | null {
  if (value === 'A' || value === 'B' || value === 'C' || value === 'D') {
    return value;
  }
  return null;
}

/**
 * Pure helper computing a visible, accessible bilingual verdict for a single
 * practice drill modal. Reveals selected and correct option letters only after
 * checking with a valid selection. Returns 'unavailable' (with no correct/wrong
 * mark) when the answer key is missing or withheld.
 */
export function evaluatePracticeDrillVerdict(params: {
  selectedAnswer: unknown;
  correctAnswer: unknown;
  isChecked: boolean;
}): PracticeDrillVerdict {
  const selectedOption = normalizeValidOptionKey(params.selectedAnswer);
  const correctOption = normalizeValidOptionKey(params.correctAnswer);

  if (!params.isChecked || !selectedOption) {
    return {
      status: 'idle',
      isChecked: false,
      selectedOption,
      correctOption: null,
      labelHindi: '',
      labelEnglish: '',
      fullLabel: '',
      detailText: ''
    };
  }

  if (!correctOption) {
    return {
      status: 'unavailable',
      isChecked: true,
      selectedOption,
      correctOption: null,
      labelHindi: 'उत्तर कुंजी उपलब्ध नहीं है',
      labelEnglish: 'Answer key unavailable',
      fullLabel: 'उत्तर कुंजी उपलब्ध नहीं है / Answer key unavailable',
      detailText: `आपका चयन: विकल्प ${selectedOption} • Selected: Option ${selectedOption}`
    };
  }

  if (selectedOption === correctOption) {
    return {
      status: 'correct',
      isChecked: true,
      selectedOption,
      correctOption,
      labelHindi: 'आपका उत्तर सही है',
      labelEnglish: 'Correct',
      fullLabel: 'आपका उत्तर सही है / Correct',
      detailText: `आपका चयन: विकल्प ${selectedOption} • सही उत्तर: विकल्प ${correctOption}`
    };
  }

  return {
    status: 'incorrect',
    isChecked: true,
    selectedOption,
    correctOption,
    labelHindi: 'आपका उत्तर गलत है',
    labelEnglish: 'Incorrect',
    fullLabel: 'आपका उत्तर गलत है / Incorrect',
    detailText: `आपका चयन: विकल्प ${selectedOption} • सही उत्तर: विकल्प ${correctOption}`
  };
}

