import React from 'react';
import { ShieldCheck, Mail, ExternalLink } from 'lucide-react';
import { getConfiguredContactEmail } from '../../lib/contactValidation';
import { useQuiz } from '../../context/QuizContext';

export const PrivacyPolicyPage: React.FC = () => {
  const { setActiveSection } = useQuiz();
  const configuredEmail = getConfiguredContactEmail(
    import.meta.env.VITE_CONTACT_EMAIL as string | undefined
  );

  const sections = [
    {
      num: '01',
      title: '1. Information We Collect (हम कौन-सी जानकारी एकत्र करते हैं)',
      hindi:
        'हम वेबसाइट के उपयोग के दौरान निम्न जानकारी एकत्र कर सकते हैं: नाम और ईमेल एड्रेस (यदि उपयोगकर्ता स्वयं लॉगिन/पंजीकरण या Contact Form के माध्यम से प्रदान करता है), टेस्ट से संबंधित जानकारी व परिणाम (Test Attempts, Answers, Scores), तथा वेबसाइट उपयोग से संबंधित बुनियादी तकनीकी जानकारी।',
      english:
        'When you register, sign in via Firebase Authentication, attempt tests, or submit the Contact Us form, we may collect your name, email address, role/profile details, examination responses and scores, bookmarked questions, and standard browser/device request metadata needed to operate the service.'
    },
    {
      num: '02',
      title: '2. Public Leaderboard Visibility (सार्वजनिक लीडरबोर्ड दृश्यता)',
      hindi:
        'जब आप कोई आधिकारिक (Official) टेस्ट सबमिट करते हैं, तो आपकी सार्वजनिक लीडरबोर्ड प्रविष्टि—जिसमें आपका नाम (Name), अवतार (Avatar), कुल प्रयासों की संख्या (Attempts), सटीकता (Accuracy), अंक (Points) और रैंक (Rank) शामिल हैं—वेबसाइट पर सभी विज़िटर्स को लॉगिन करने से पहले भी दिखाई देती है। सार्वजनिक लीडरबोर्ड प्रोफाइल निजी (Private) नहीं होती हैं। आपका ईमेल पता, व्यक्तिगत उत्तर और निजी पर-टेस्ट प्रयास विवरण इस सार्वजनिक लीडरबोर्ड में प्रदर्शित नहीं किए जाते।',
      english:
        'When you submit an official assessment, your public leaderboard entry—including your display name, avatar, number of attempts, accuracy percentage, points, and rank—is publicly visible to all visitors even before login. Public leaderboard profiles are NOT private. Your email address, submitted answers, and individual per-test attempt records are not displayed on the public leaderboard.'
    },
    {
      num: '03',
      title: '3. How We Use Information (जानकारी का उपयोग)',
      hindi:
        'हम जानकारी का उपयोग वेबसाइट की सुविधाएँ उपलब्ध कराने, टेस्ट और परिणामों को मैनेज करने और उपयोगकर्ताओं की समस्याओं का समाधान करने के लिए करते हैं। Contact Form में दिया गया नाम, ईमेल, विषय और संदेश—यदि प्रोजेक्ट मालिक ने support webhook सेट किया है तो वहाँ भेजा जाएगा; अन्यथा Firebase Firestore में सहेजने की कोशिश की जाएगी। प्राप्तकर्ता वर्तमान configuration पर निर्भर करता है।',
      english:
        'Collected data is used to deliver online MCQ tests and practice tools, store test results and leaderboard rankings, verify teacher/admin permissions, respond to contact inquiries, and maintain platform reliability. The Contact Us form sends the submitted name, email, subject, and message to a support webhook configured by the project owner when one is configured; otherwise the app attempts to save it in Firebase Firestore through its server service or your signed-in session. The recipient depends on the current configuration.'
    },
    {
      num: '04',
      title: '4. Cookies & Browser Storage (कुकीज़ और ब्राउज़र स्टोरेज)',
      hindi:
        'हमारी वेबसाइट Cookies और समान ब्राउज़र तकनीकों का उपयोग कर सकती है, ताकि लॉगिन सत्र, टेस्ट टाइमर रिकवरी और वेबसाइट का अनुभव बेहतर बनाया जा सके।',
      english:
        'Sanskar-X-NarutoQuiz uses Firebase Authentication session persistence and browser storage (such as localStorage/sessionStorage) to keep you signed in and preserve active exam progress if your browser refreshes. Optional analytics or advertising cookies are not active unless explicitly enabled.'
    },
    {
      num: '05',
      title: '5. Google AdSense and Third-Party Advertising (योजनाबद्ध विज्ञापन नीति)',
      hindi:
        'भविष्य में हमारी वेबसाइट Google AdSense जैसे Third-Party Advertising Services का उपयोग कर सकती है। ये सेवाएँ Cookies या अन्य तकनीकों का उपयोग करके विज्ञापन दिखा सकती हैं और तब Google की विज्ञापन व गोपनीयता नीतियाँ लागू हो सकती हैं।',
      english:
        'Planned Future Feature Notice: Google AdSense and third-party ad networks are NOT currently active or approved on Sanskar-X-NarutoQuiz. In the future, if Google AdSense is enabled, third-party vendors may use cookies to serve relevant ads in accordance with Google’s advertising and privacy policies.'
    },
    {
      num: '06',
      title: '6. Data Security (डेटा सुरक्षा)',
      hindi:
        'हम उपयोगकर्ताओं की जानकारी को सुरक्षित रखने के लिए उचित तकनीकी उपाय अपनाने का प्रयास करते हैं। हालाँकि, इंटरनेट पर डेटा ट्रांसमिशन की पूर्ण सुरक्षा की गारंटी नहीं दी जा सकती।',
      english:
        'The application uses Firebase Authentication and keeps Gemini API keys on the server. Firestore Security Rules are intended to restrict direct client access, but their protection depends on the correct rules being deployed for the active Firebase project; operators must verify those rules before launch. The hosted site uses HTTPS for data in transit. No internet transmission or electronic storage system can be guaranteed 100% secure.'
    },
    {
      num: '07',
      title: '7. Third-Party Links (तृतीय-पक्ष लिंक)',
      hindi:
        'हमारी वेबसाइट पर अन्य वेबसाइटों के Links हो सकते हैं। उन बाहरी वेबसाइटों की Privacy Policy और Content के लिए हम जिम्मेदार नहीं हैं।',
      english:
        'Our platform may contain links to external educational resources or third-party services (such as Google sign-in). We are not responsible for the privacy practices or content of external websites.'
    },
    {
      num: '08',
      title: "8. Children's Privacy (बच्चों की गोपनीयता)",
      hindi:
        'हम बच्चों की गोपनीयता का सम्मान करते हैं। किसी भी बच्चे की व्यक्तिगत जानकारी एकत्र करने के मामले में लागू कानूनों और आवश्यक अभिभावकीय सहमति का पालन किया जाएगा।',
      english:
        'We respect the privacy of younger learners. Any collection or processing of personal information for minors follows applicable laws and requires appropriate parental or guardian consent where required.'
    },
    {
      num: '09',
      title: '9. AI Question Generation (AI प्रश्न निर्माण)',
      hindi:
        'AI से प्रश्न बनाने की सुविधा अभी डिफ़ॉल्ट रूप से बंद है। यदि इसे भविष्य में योग्य उपयोगकर्ताओं के लिए सक्षम किया गया, तो स्वीकृत शिक्षक द्वारा भेजे गए विषय, टॉपिक, कठिनाई स्तर, भाषा, प्रश्नों की संख्या और उनके निर्देश या संदर्भ सामग्री Google Gemini को प्रश्नों का मसौदा बनाने के लिए भेजे जाएंगे। कृपया निर्देश या संदर्भ सामग्री में व्यक्तिगत या गोपनीय जानकारी शामिल न करें।',
      english:
        'AI question generation is disabled by default. If it is enabled later for an eligible audience, an approved teacher’s subject, topic, difficulty, language, question count, and any instructions or reference material they submit will be sent to Google Gemini to draft questions. Please do not include personal or confidential information in those instructions or materials.'
    },
    {
      num: '10',
      title: '10. Data Retention and Requests (डेटा अवधि और अनुरोध)',
      hindi:
        'इस नीति में डेटा रखने की कोई निश्चित अवधि प्रकाशित नहीं है। अपने खाते या डेटा तक पहुँच, सुधार, निर्यात या हटाने के बारे में पूछने के लिए Contact Us के माध्यम से प्रशासक से संपर्क करें। अनुरोध की समीक्षा मैन्युअल रूप से की जा सकती है और खाते के स्वामित्व की पुष्टि माँगी जा सकती है। परीक्षा की अखंडता, सुरक्षा या लागू कानूनी दायित्वों के लिए कुछ रिकॉर्ड रखना आवश्यक हो सकता है।',
      english:
        'This policy does not publish a fixed data-retention period. To ask about access to, correction, export, or deletion of account data, contact the administrator through Contact Us. Requests may be reviewed manually and account ownership may need to be verified. Some records may need to be retained for examination integrity, security, or legal obligations.'
    },
    {
      num: '11',
      title: '11. Changes to This Policy (नीति में परिवर्तन)',
      hindi:
        'हम समय-समय पर इस Privacy Policy को अपडेट कर सकते हैं। अपडेट की गई Policy इसी पेज पर नई तारीख के साथ प्रकाशित की जाएगी।',
      english:
        'We may update this Privacy Policy periodically as platform features evolve. Any revisions will be posted directly on this page with an updated effective date.'
    }
  ];

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-8">
      {/* Header */}
      <header className="glass-panel p-6 sm:p-10 rounded-3xl border border-[#FF8C32]/25 space-y-4">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono text-slate-400">
          <span className="text-[#FF8C32] font-bold uppercase tracking-wider flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" />
            <span>Privacy Policy</span>
          </span>
          <span aria-hidden="true" className="hidden sm:inline">•</span>
          <span>Last Updated: 16 November 2026</span>
        </div>

        <h1 className="font-heading text-3xl sm:text-4xl font-extrabold text-white">
          Privacy Policy – <span className="text-[#FF8C32]">Sanskar-X-NarutoQuiz</span>
        </h1>

        <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
          Sanskar-X-NarutoQuiz में हम अपने उपयोगकर्ताओं की गोपनीयता का सम्मान करते हैं। यह Privacy Policy बताती है कि हमारी वेबसाइट पर आने वाले उपयोगकर्ताओं की जानकारी कैसे एकत्रित, उपयोग और सुरक्षित की जाती है।
        </p>
      </header>

      {/* Sections 1 - 11 */}
      <div className="space-y-4">
        {sections.map(sec => (
          <section
            key={sec.num}
            className="glass-card p-6 sm:p-7 rounded-3xl border border-white/10 space-y-3"
          >
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-xs font-bold text-[#FF8C32]">{sec.num}.</span>
              <h2 className="font-heading text-lg sm:text-xl font-bold text-white">
                {sec.title}
              </h2>
            </div>
            <p className="text-sm text-slate-200 leading-relaxed">{sec.hindi}</p>
            <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">{sec.english}</p>
          </section>
        ))}

        {/* Section 12: Contact Us */}
        <section className="glass-panel p-6 sm:p-8 rounded-3xl border border-[#FF8C32]/25 space-y-4">
          <div className="flex items-baseline gap-2.5">
            <span className="font-mono text-xs font-bold text-[#FF8C32]">12.</span>
            <h2 className="font-heading text-lg sm:text-xl font-bold text-white">
              12. Contact Us (संपर्क करें)
            </h2>
          </div>

          <p className="text-sm text-slate-300 leading-relaxed">
            Privacy Policy से संबंधित किसी भी प्रश्न, डेटा सुधार अनुरोध या सहायता के लिए हमसे संपर्क करें:
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm bg-slate-900/70 p-4 rounded-2xl border border-white/10">
            <div>
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">
                Website
              </span>
              <span className="text-white font-semibold">Sanskar-X-NarutoQuiz</span>
            </div>

            <div>
              <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block">
                Email
              </span>
              {configuredEmail ? (
                <a
                  href={`mailto:${configuredEmail}`}
                  className="text-[#FF8C32] hover:underline font-medium break-all"
                >
                  {configuredEmail}
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveSection('contact')}
                  className="text-[#FF8C32] hover:underline font-medium text-left cursor-pointer"
                >
                  Available via Contact Us Form →
                </button>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveSection('contact')}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs sm:text-sm transition cursor-pointer"
          >
            <Mail className="w-4 h-4" />
            <span>Open Contact Us Page</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </section>
      </div>
    </div>
  );
};
