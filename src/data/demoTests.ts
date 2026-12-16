import { Test } from '../types/quiz';
import { isDemoModeEnvironment } from '../lib/demoMode';

const DEMO_CREATED_AT = '2026-01-01T00:00:00.000Z';

export const DEMO_TESTS: Test[] = [
  {
    id: 'demo-daily-rajasthan-gk',
    isDemo: true,
    title: 'DEMO: राजस्थान सामान्य ज्ञान डेली स्प्रिंट (Daily Test)',
    description: 'DEMO — scores are not official and are not saved. Rajasthan geography, heritage, and local governance practice MCQs.',
    category: 'Daily Test',
    subject: 'Rajasthan GK & Culture',
    topic: 'राजस्थान भूगोल, विरासत एवं प्रशासन',
    durationMinutes: 8,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy: 'demo-preview',
    teacherName: 'DEMO Practice Pack',
    createdAt: DEMO_CREATED_AT,
    questions: [
      {
        id: 'demo-daily-q1',
        testId: 'demo-daily-rajasthan-gk',
        statement: 'अरावली पर्वतमाला की सर्वोच्च चोटी "गुरु शिखर" (1722 मी.) राजस्थान के किस जिले में स्थित है?',
        options: {
          A: 'सिरोही',
          B: 'उदयपुर',
          C: 'अजमेर',
          D: 'राजसमंद'
        },
        correctAnswer: 'A',
        explanation: 'गुरु शिखर (1722 मीटर) सिरोही जिले के माउंट आबू क्षेत्र में स्थित है। कर्नल जेम्स टॉड ने इसे "संतों का शिखर" कहा था।',
        subject: 'Rajasthan GK & Culture',
        topic: 'राजस्थान का भूगोल',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-daily-q2',
        testId: 'demo-daily-rajasthan-gk',
        statement: 'जयपुर स्थित प्रसिद्ध "हवा महल" का निर्माण 1799 ई. में किस शासक ने करवाया था?',
        options: {
          A: 'सवाई जयसिंह द्वितीय',
          B: 'सवाई प्रताप सिंह',
          C: 'सवाई मानसिंह द्वितीय',
          D: 'मिर्जा राजा जयसिंह'
        },
        correctAnswer: 'B',
        explanation: 'हवा महल का निर्माण 1799 ई. में सवाई प्रताप सिंह ने करवाया था और इसके मुख्य वास्तुकार लालचंद उस्ताद थे।',
        subject: 'Rajasthan GK & Culture',
        topic: 'राजस्थान स्थापत्य कला',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-daily-q3',
        testId: 'demo-daily-rajasthan-gk',
        statement: 'भारत में त्रि-स्तरीय पंचायती राज व्यवस्था का शुभारंभ 2 अक्टूबर 1959 को राजस्थान के किस जिले से हुआ?',
        options: {
          A: 'बीकानेर',
          B: 'जोधपुर',
          C: 'नागौर',
          D: 'कोटा'
        },
        correctAnswer: 'C',
        explanation: 'प्रधानमंत्री पं. जवाहरलाल नेहरू ने 2 अक्टूबर 1959 को राजस्थान के नागौर जिले (बगदरी गाँव) से पंचायती राज का औपचारिक शुभारंभ किया था।',
        subject: 'Rajasthan GK & Culture',
        topic: 'राजस्थान की राजव्यवस्था',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-daily-q4',
        testId: 'demo-daily-rajasthan-gk',
        statement: 'राजस्थान में मीठे पानी की सबसे बड़ी कृत्रिम झील "जयसमंद झील" (ढेबर झील) किस जिले में स्थित है?',
        options: {
          A: 'राजसमंद',
          B: 'पुष्कर (अजमेर)',
          C: 'बांसवाड़ा',
          D: 'सलूम्बर / उदयपुर क्षेत्र'
        },
        correctAnswer: 'D',
        explanation: 'गोमती नदी पर महाराणा जयसिंह द्वारा निर्मित जयसमंद झील (ढेबर झील) राजस्थान की सबसे बड़ी मीठे पानी की कृत्रिम झील है।',
        subject: 'Rajasthan GK & Culture',
        topic: 'राजस्थान की झीलें',
        difficulty: 'Medium',
        marks: 2
      },
      {
        id: 'demo-daily-q5',
        testId: 'demo-daily-rajasthan-gk',
        statement: 'राजस्थान के राज्य वृक्ष "खेजड़ी" का वैज्ञानिक नाम क्या है?',
        options: {
          A: 'प्रोसोपिस सिनेरेरिया (Prosopis cineraria)',
          B: 'टेकोमेला अंडुलाटा (Tecomella undulata)',
          C: 'फाइकस रिलीजिओसा (Ficus religiosa)',
          D: 'अजाडिरेक्टा इंडिका (Azadirachta indica)'
        },
        correctAnswer: 'A',
        explanation: 'खेजड़ी (Prosopis cineraria) को 1983 में राजस्थान का राज्य वृक्ष घोषित किया गया, जबकि रोहिड़ा (Tecomella undulata) राज्य पुष्प है।',
        subject: 'Rajasthan GK & Culture',
        topic: 'राजस्थान के प्रतीक चिह्न',
        difficulty: 'Medium',
        marks: 2
      }
    ]
  },
  {
    id: 'demo-weekly-polity-hindi',
    isDemo: true,
    title: 'DEMO: भारतीय राजव्यवस्था एवं हिंदी साप्ताहिक परीक्षा (Weekly Test)',
    description: 'DEMO — scores are not official and are not saved. Weekly drill covering Indian Constitution and Hindi Grammar.',
    category: 'Weekly Test',
    subject: 'Indian Polity & Hindi',
    topic: 'संविधान एवं हिंदी व्याकरण',
    durationMinutes: 8,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy: 'demo-preview',
    teacherName: 'DEMO Practice Pack',
    createdAt: DEMO_CREATED_AT,
    questions: [
      {
        id: 'demo-weekly-q1',
        testId: 'demo-weekly-polity-hindi',
        statement: 'भारतीय संविधान के किस अनुच्छेद के अंतर्गत "अस्पृश्यता का अंत" (Abolition of Untouchability) किया गया है?',
        options: {
          A: 'अनुच्छेद 15',
          B: 'अनुच्छेद 17',
          C: 'अनुच्छेद 19',
          D: 'अनुच्छेद 21'
        },
        correctAnswer: 'B',
        explanation: 'संविधान के भाग-3 (मौलिक अधिकार) के अनुच्छेद 17 द्वारा अस्पृश्यता का अंत किया गया है और इसका आचरण विधि द्वारा दंडनीय अपराध है।',
        subject: 'Indian Polity & Governance',
        topic: 'मौलिक अधिकार',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-weekly-q2',
        testId: 'demo-weekly-polity-hindi',
        statement: '"सूर्योदय" शब्द का सही संधि-विच्छेद कौन-सा है?',
        options: {
          A: 'सूर्यो + दय',
          B: 'सूर्य + उदय',
          C: 'सूर + उदय',
          D: 'सूर्य + ओदय'
        },
        correctAnswer: 'B',
        explanation: '"सूर्य + उदय = सूर्योदय" में गुण स्वर संधि (अ + उ = ओ) प्रयुक्त हुई है।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'संधि',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-weekly-q3',
        testId: 'demo-weekly-polity-hindi',
        statement: 'भारतीय संविधान की किस अनुसूची में भारत की 22 मान्यता प्राप्त भाषाओं का उल्लेख है?',
        options: {
          A: 'सातवीं अनुसूची',
          B: 'आठवीं अनुसूची',
          C: 'नौवीं अनुसूची',
          D: 'दसवीं अनुसूची'
        },
        correctAnswer: 'B',
        explanation: 'आठवीं अनुसूची में वर्तमान में 22 भारतीय भाषाएँ सम्मिलित हैं। मूल संविधान में इनकी संख्या 14 थी।',
        subject: 'Indian Polity & Governance',
        topic: 'संविधान की अनुसूचियाँ',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-weekly-q4',
        testId: 'demo-weekly-polity-hindi',
        statement: '"यथाशक्ति" शब्द में कौन-सा समास है?',
        options: {
          A: 'तत्पुरुष समास',
          B: 'द्वंद्व समास',
          C: 'अव्ययीभाव समास',
          D: 'बहुव्रीहि समास'
        },
        correctAnswer: 'C',
        explanation: '"यथाशक्ति" (शक्ति के अनुसार) में पूर्वपद "यथा" एक अव्यय है और प्रधान है, इसलिए यहाँ अव्ययीभाव समास है।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'समास',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-weekly-q5',
        testId: 'demo-weekly-polity-hindi',
        statement: 'भारतीय संविधान में "राज्य के नीति निर्देशक तत्व" (DPSP) किस देश के संविधान से प्रेरित हैं?',
        options: {
          A: 'आयरलैंड',
          B: 'संयुक्त राज्य अमेरिका',
          C: 'कनाडा',
          D: 'ऑस्ट्रेलिया'
        },
        correctAnswer: 'A',
        explanation: 'संविधान के भाग-4 (अनुच्छेद 36–51) में निहित नीति निर्देशक तत्व आयरलैंड के संविधान से लिए गए हैं।',
        subject: 'Indian Polity & Governance',
        topic: 'संविधान के स्रोत',
        difficulty: 'Easy',
        marks: 2
      }
    ]
  },
  {
    id: 'demo-mock-india-rajasthan-gs',
    isDemo: true,
    title: 'DEMO: भारत एवं राजस्थान सामान्य अध्ययन मॉक टेस्ट (Mock Test)',
    description: 'DEMO — scores are not official and are not saved. Mixed Mock Exam pattern with Rajasthan history, Indian polity & general science.',
    category: 'Mock Test',
    subject: 'General Studies',
    topic: 'भारत एवं राजस्थान GS मिश्रित अभ्यास',
    durationMinutes: 8,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy: 'demo-preview',
    teacherName: 'DEMO Practice Pack',
    createdAt: DEMO_CREATED_AT,
    questions: [
      {
        id: 'demo-mock-q1',
        testId: 'demo-mock-india-rajasthan-gs',
        statement: '1857 के स्वतंत्रता संग्राम के समय राजस्थान में कुल कितनी ब्रिटिश सैनिक छावनियाँ थीं?',
        options: {
          A: '4',
          B: '5',
          C: '6',
          D: '8'
        },
        correctAnswer: 'C',
        explanation: '1857 की क्रांति के समय राजस्थान में 6 सैनिक छावनियाँ थीं: नसीराबाद, नीमच, देवली, एरिनपुरा, ब्यावर और खेरवाड़ा।',
        subject: 'History of Rajasthan',
        topic: '1857 की क्रांति',
        difficulty: 'Medium',
        marks: 2
      },
      {
        id: 'demo-mock-q2',
        testId: 'demo-mock-india-rajasthan-gs',
        statement: 'भारत में "हरित क्रांति" (Green Revolution) का जनक किसे माना जाता है?',
        options: {
          A: 'डॉ. वर्गीज कुरियन',
          B: 'डॉ. एम. एस. स्वामीनाथन',
          C: 'डॉ. होमी जहाँगीर भाभा',
          D: 'डॉ. सी. वी. रमन'
        },
        correctAnswer: 'B',
        explanation: 'भारत में हरित क्रांति के जनक डॉ. एम. एस. स्वामीनाथन हैं, जबकि डॉ. वर्गीज कुरियन श्वेत क्रांति के जनक हैं।',
        subject: 'Indian Economy & Agriculture',
        topic: 'हरित क्रांति',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-mock-q3',
        testId: 'demo-mock-india-rajasthan-gs',
        statement: 'मानव शरीर में रक्त का थक्का (Blood Clotting) जमने के लिए कौन-सा विटामिन आवश्यक होता है?',
        options: {
          A: 'विटामिन A',
          B: 'विटामिन C',
          C: 'विटामिन D',
          D: 'विटामिन K'
        },
        correctAnswer: 'D',
        explanation: 'विटामिन K (फाइलोक्विनोन) प्रोथ्रॉम्बिन प्रोटीन के संश्लेषण द्वारा रक्त का थक्का जमाने में सहायक होता है।',
        subject: 'General Science & Tech',
        topic: 'मानव जीव विज्ञान',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-mock-q4',
        testId: 'demo-mock-india-rajasthan-gs',
        statement: 'हड़प्पाकालीन प्रमुख स्थल "कालीबंगा" (हनुमानगढ़, राजस्थान) किस नदी के तट पर स्थित था?',
        options: {
          A: 'चंबल नदी',
          B: 'लूनी नदी',
          C: 'घग्घर (प्राचीन सरस्वती) नदी',
          D: 'बनास नदी'
        },
        correctAnswer: 'C',
        explanation: 'कालीबंगा हनुमानगढ़ जिले में घग्घर नदी (प्राचीन सरस्वती/दृषद्वती) के किनारे स्थित था, जहाँ जुते हुए खेत के साक्ष्य मिले हैं।',
        subject: 'History of Rajasthan',
        topic: 'प्राचीन सभ्यताएँ',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-mock-q5',
        testId: 'demo-mock-india-rajasthan-gs',
        statement: 'भारत की संविधान सभा के स्थायी अध्यक्ष (Permanent President) कौन चुने गए थे?',
        options: {
          A: 'डॉ. सच्चिदानंद सिन्हा',
          B: 'डॉ. राजेंद्र प्रसाद',
          C: 'डॉ. बी. आर. आंबेडकर',
          D: 'पं. जवाहरलाल नेहरू'
        },
        correctAnswer: 'B',
        explanation: '11 दिसंबर 1946 को डॉ. राजेंद्र प्रसाद संविधान सभा के स्थायी अध्यक्ष निर्वाचित हुए, जबकि 9 दिसंबर को डॉ. सच्चिदानंद सिन्हा अस्थायी अध्यक्ष थे।',
        subject: 'Indian Polity & Governance',
        topic: 'संविधान सभा',
        difficulty: 'Easy',
        marks: 2
      }
    ]
  },
  {
    id: 'demo-pyq-rajasthan-india',
    isDemo: true,
    title: 'DEMO: भारत एवं राजस्थान विगत परीक्षा प्रश्न अभ्यास (PYQ Test)',
    description: 'DEMO — scores are not official and are not saved. Selected India & Rajasthan competitive exam PYQ-style MCQs.',
    category: 'PYQ Test',
    subject: 'Previous Year Questions',
    topic: 'RPSC / RSSB / SSC PYQ संग्रह',
    durationMinutes: 8,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy: 'demo-preview',
    teacherName: 'DEMO Practice Pack',
    createdAt: DEMO_CREATED_AT,
    questions: [
      {
        id: 'demo-pyq-q1',
        testId: 'demo-pyq-rajasthan-india',
        statement: 'जून 1576 ई. में लड़ा गया ऐतिहासिक "हल्दीघाटी का युद्ध" किनके मध्य हुआ था?',
        options: {
          A: 'महाराणा सांगा और बाबर',
          B: 'महाराणा प्रताप और अकबर (मानसिंह के नेतृत्व में मुगल सेना)',
          C: 'राव मालदेव और शेरशाह सूरी',
          D: 'राणा रतन सिंह और अलाउद्दीन खिलजी'
        },
        correctAnswer: 'B',
        explanation: 'हल्दीघाटी का युद्ध 18 जून 1576 ई. को मेवाड़ के महाराणा प्रताप और आमेर के राजा मानसिंह के नेतृत्व वाली मुगल सेना के बीच लड़ा गया।',
        subject: 'History of Rajasthan',
        topic: 'मेवाड़ का इतिहास',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-pyq-q2',
        testId: 'demo-pyq-rajasthan-india',
        statement: 'भारतीय संविधान की प्रस्तावना में "समाजवादी", "पंथनिरपेक्ष" और "अखंडता" शब्द किस संशोधन द्वारा जोड़े गए?',
        options: {
          A: '42वाँ संविधान संशोधन, 1976',
          B: '44वाँ संविधान संशोधन, 1978',
          C: '73वाँ संविधान संशोधन, 1992',
          D: '86वाँ संविधान संशोधन, 2002'
        },
        correctAnswer: 'A',
        explanation: '42वें संविधान संशोधन अधिनियम, 1976 द्वारा प्रस्तावना में समाजवादी, पंथनिरपेक्ष और अखंडता शब्द जोड़े गए।',
        subject: 'Indian Polity & Governance',
        topic: 'संविधान की प्रस्तावना',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-pyq-q3',
        testId: 'demo-pyq-rajasthan-india',
        statement: 'विश्व प्रसिद्ध "केवलादेव राष्ट्रीय उद्यान" (घना पक्षी विहार) राजस्थान के किस जिले में स्थित है?',
        options: {
          A: 'अलवर',
          B: 'सवाई माधोपुर',
          C: 'भरतपुर',
          D: 'जैसलमेर'
        },
        correctAnswer: 'C',
        explanation: 'केवलादेव राष्ट्रीय उद्यान भरतपुर जिले में स्थित है, जो यूनेस्को विश्व धरोहर स्थल तथा प्रवासी पक्षियों (साइबेरियन सारस) के लिए प्रसिद्ध है।',
        subject: 'Rajasthan GK & Culture',
        topic: 'राजस्थान के वन्यजीव अभयारण्य',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-pyq-q4',
        testId: 'demo-pyq-rajasthan-india',
        statement: 'ध्वनि तरंगें (Sound Waves) निम्नलिखित में से किसमें से होकर गमन नहीं कर सकतीं?',
        options: {
          A: 'इस्पात (ठोस)',
          B: 'जल (द्रव)',
          C: 'वायु (गैस)',
          D: 'निर्वात (Vacuum)'
        },
        correctAnswer: 'D',
        explanation: 'ध्वनि यांत्रिक तरंग है जिसे संचरण के लिए माध्यम आवश्यक है; अतः यह निर्वात (Vacuum) में गमन नहीं कर सकती।',
        subject: 'General Science & Tech',
        topic: 'ध्वनि एवं तरंगें',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-pyq-q5',
        testId: 'demo-pyq-rajasthan-india',
        statement: 'कर्क रेखा (23°30′ उत्तरी अक्षांश) भारत के कुल कितने राज्यों से होकर गुजरती है?',
        options: {
          A: '6 राज्य',
          B: '7 राज्य',
          C: '8 राज्य',
          D: '9 राज्य'
        },
        correctAnswer: 'C',
        explanation: 'कर्क रेखा भारत के 8 राज्यों (गुजरात, राजस्थान, मध्य प्रदेश, छत्तीसगढ़, झारखंड, पश्चिम बंगाल, त्रिपुरा, मिजोरम) से होकर गुजरती है।',
        subject: 'Geography of India',
        topic: 'भारत का भौगोलिक विस्तार',
        difficulty: 'Easy',
        marks: 2
      }
    ]
  },
  {
    id: 'demo-chapter-fundamental-rights',
    isDemo: true,
    title: 'DEMO: मौलिक अधिकार एवं नीति निर्देशक तत्व (Chapter Test)',
    description: 'DEMO — scores are not official and are not saved. Focused chapter test on Articles 12–51 of the Constitution of India.',
    category: 'Chapter Test',
    subject: 'Indian Polity & Governance',
    topic: 'मौलिक अधिकार एवं नीति निर्देशक तत्व',
    durationMinutes: 8,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy: 'demo-preview',
    teacherName: 'DEMO Practice Pack',
    createdAt: DEMO_CREATED_AT,
    questions: [
      {
        id: 'demo-chapter-q1',
        testId: 'demo-chapter-fundamental-rights',
        statement: 'डॉ. बी. आर. आंबेडकर ने किस अनुच्छेद को "भारतीय संविधान का हृदय और आत्मा" कहा था?',
        options: {
          A: 'अनुच्छेद 14',
          B: 'अनुच्छेद 19',
          C: 'अनुच्छेद 32',
          D: 'अनुच्छेद 368'
        },
        correctAnswer: 'C',
        explanation: 'अनुच्छेद 32 (संवैधानिक उपचारों का अधिकार) मौलिक अधिकारों के संरक्षण हेतु सर्वोच्च न्यायालय में रिट दायर करने की गारंटी देता है।',
        subject: 'Indian Polity & Governance',
        topic: 'मौलिक अधिकार (भाग-3)',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-chapter-q2',
        testId: 'demo-chapter-fundamental-rights',
        statement: 'किस संविधान संशोधन द्वारा "संपत्ति के अधिकार" को मौलिक अधिकार से हटाकर अनुच्छेद 300A के तहत विधिक अधिकार बनाया गया?',
        options: {
          A: '42वाँ संशोधन (1976)',
          B: '44वाँ संशोधन (1978)',
          C: '52वाँ संशोधन (1985)',
          D: '61वाँ संशोधन (1989)'
        },
        correctAnswer: 'B',
        explanation: '44वें संविधान संशोधन अधिनियम, 1978 द्वारा संपत्ति के अधिकार को मौलिक अधिकारों से हटाकर अनुच्छेद 300A में कानूनी अधिकार बनाया गया।',
        subject: 'Indian Polity & Governance',
        topic: 'मौलिक अधिकार (भाग-3)',
        difficulty: 'Medium',
        marks: 2
      },
      {
        id: 'demo-chapter-q3',
        testId: 'demo-chapter-fundamental-rights',
        statement: 'राष्ट्रीय आपातकाल (अनुच्छेद 352) के दौरान भी किन दो अनुच्छेदों के अंतर्गत प्राप्त मौलिक अधिकार निलंबित नहीं किए जा सकते?',
        options: {
          A: 'अनुच्छेद 14 और 15',
          B: 'अनुच्छेद 19 और 20',
          C: 'अनुच्छेद 20 और 21',
          D: 'अनुच्छेद 25 और 26'
        },
        correctAnswer: 'C',
        explanation: '44वें संविधान संशोधन के पश्चात अनुच्छेद 20 (दोषसिद्धि से संरक्षण) तथा अनुच्छेद 21 (प्राण और दैहिक स्वतंत्रता) आपातकाल में भी निलंबित नहीं हो सकते।',
        subject: 'Indian Polity & Governance',
        topic: 'आपातकालीन उपबंध एवं अधिकार',
        difficulty: 'Medium',
        marks: 2
      },
      {
        id: 'demo-chapter-q4',
        testId: 'demo-chapter-fundamental-rights',
        statement: '86वें संविधान संशोधन, 2002 द्वारा जोड़ा गया अनुच्छेद 21A किस अधिकार से संबंधित है?',
        options: {
          A: 'सूचना का अधिकार',
          B: '6 से 14 वर्ष के बच्चों के लिए निःशुल्क एवं अनिवार्य शिक्षा का अधिकार',
          C: 'मतदान का अधिकार',
          D: 'विदेश यात्रा का अधिकार'
        },
        correctAnswer: 'B',
        explanation: '86वें संविधान संशोधन, 2002 द्वारा अनुच्छेद 21A जोड़कर 6 से 14 वर्ष तक के बच्चों की प्रारंभिक शिक्षा को मौलिक अधिकार बनाया गया।',
        subject: 'Indian Polity & Governance',
        topic: 'शिक्षा का अधिकार',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-chapter-q5',
        testId: 'demo-chapter-fundamental-rights',
        statement: 'संविधान के किस अनुच्छेद में राज्य को "ग्राम पंचायतों का संगठन" करने का निर्देश दिया गया है?',
        options: {
          A: 'अनुच्छेद 40',
          B: 'अनुच्छेद 44',
          C: 'अनुच्छेद 48',
          D: 'अनुच्छेद 50'
        },
        correctAnswer: 'A',
        explanation: 'भाग-4 (नीति निर्देशक तत्व) का अनुच्छेद 40 ग्राम पंचायतों के गठन तथा उन्हें स्वायत्त शासन की इकाइयों के रूप में सशक्त करने से संबंधित है।',
        subject: 'Indian Polity & Governance',
        topic: 'राज्य के नीति निर्देशक तत्व',
        difficulty: 'Easy',
        marks: 2
      }
    ]
  },
  {
    id: 'demo-subject-general-hindi',
    isDemo: true,
    title: 'DEMO: सामान्य हिंदी व्याकरण विषय-वार टेस्ट (Subject-wise Test)',
    description: 'DEMO — scores are not official and are not saved. General Hindi practice covering पर्यायवाची, विलोम, शुद्ध वर्तनी, मुहावरे एवं उपसर्ग.',
    category: 'Subject-wise Test',
    subject: 'General Hindi (सामान्य हिंदी)',
    topic: 'पर्यायवाची, विलोम, वर्तनी एवं उपसर्ग',
    durationMinutes: 8,
    totalQuestions: 5,
    maxMarks: 10,
    marksPerCorrect: 2,
    negativeMarkingEnabled: true,
    negativeMarks: 0.5,
    status: 'Published',
    approvalStatus: 'Approved',
    createdBy: 'demo-preview',
    teacherName: 'DEMO Practice Pack',
    createdAt: DEMO_CREATED_AT,
    questions: [
      {
        id: 'demo-subject-q1',
        testId: 'demo-subject-general-hindi',
        statement: 'निम्नलिखित में से कौन-सा शब्द "कमल" का पर्यायवाची नहीं है?',
        options: {
          A: 'पंकज',
          B: 'जलज',
          C: 'जलद',
          D: 'सरोज'
        },
        correctAnswer: 'C',
        explanation: 'पंकज, जलज और सरोज "कमल" के पर्यायवाची हैं, जबकि "जलद" (जल देने वाला) "बादल" का पर्यायवाची है।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'पर्यायवाची शब्द',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-subject-q2',
        testId: 'demo-subject-general-hindi',
        statement: '"स्थावर" शब्द का सही विलोम शब्द क्या होगा?',
        options: {
          A: 'जंगम',
          B: 'सचेत',
          C: 'चंचल',
          D: 'स्थिर'
        },
        correctAnswer: 'A',
        explanation: '"स्थावर" (एक स्थान पर टिका हुआ) का सटीक विलोम शब्द "जंगम" (जो चल-फिर सके) होता है।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'विलोम शब्द',
        difficulty: 'Medium',
        marks: 2
      },
      {
        id: 'demo-subject-q3',
        testId: 'demo-subject-general-hindi',
        statement: 'निम्नलिखित विकल्पों में से शुद्ध वर्तनी वाला शब्द चुनिए:',
        options: {
          A: 'कवियित्री',
          B: 'कवयित्री',
          C: 'कवित्री',
          D: 'कवयत्री'
        },
        correctAnswer: 'B',
        explanation: '"कवि" शब्द का मानक शुद्ध स्त्रीलिंग रूप "कवयित्री" होता है।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'शब्द शुद्धि (वर्तनी)',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-subject-q4',
        testId: 'demo-subject-general-hindi',
        statement: '"आँखों का तारा होना" मुहावरे का उपयुक्त अर्थ क्या है?',
        options: {
          A: 'बहुत क्रोधित होना',
          B: 'अत्यधिक प्रिय होना',
          C: 'धोखा देना',
          D: 'अचानक गायब होना'
        },
        correctAnswer: 'B',
        explanation: '"आँखों का तारा होना" मुहावरे का अर्थ है—बहुत प्यारा या अत्यधिक प्रिय होना।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'मुहावरे एवं लोकोक्तियाँ',
        difficulty: 'Easy',
        marks: 2
      },
      {
        id: 'demo-subject-q5',
        testId: 'demo-subject-general-hindi',
        statement: '"प्रत्येक" शब्द में कौन-सा उपसर्ग प्रयुक्त हुआ है?',
        options: {
          A: 'प्र',
          B: 'प्रति',
          C: 'प्रत्य',
          D: 'पर'
        },
        correctAnswer: 'B',
        explanation: '"प्रत्येक" (प्रति + एक) में यण स्वर संधि है तथा इसका मूल उपसर्ग "प्रति" है।',
        subject: 'General Hindi (सामान्य हिंदी)',
        topic: 'उपसर्ग एवं प्रत्यय',
        difficulty: 'Easy',
        marks: 2
      }
    ]
  }
];

export function getDemoTestsForPreview(): Test[] {
  return isDemoModeEnvironment() ? DEMO_TESTS : [];
}
