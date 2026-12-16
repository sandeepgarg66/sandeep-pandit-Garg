import React from 'react';
import {
  BookOpen,
  Target,
  CheckCircle2,
  Compass,
  Award,
  Layers,
  ArrowRight,
  Mail
} from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';

export const AboutUsPage: React.FC = () => {
  const { setActiveSection } = useQuiz();

  const features = [
    {
      title: 'Online MCQ Practice Tests',
      hindi: 'ऑनलाइन MCQ अभ्यास टेस्ट',
      description:
        'Timed and structured online mock tests across Daily, Weekly, Mock, Chapter, Subject-wise, and PYQ categories.'
    },
    {
      title: 'Multiple Choice Questions',
      hindi: 'मानक 4-विकल्प बहुविकल्पीय प्रश्न',
      description:
        'Curated four-option (A–D) MCQs with authoritative explanations and bilingual English/Hindi support where available.'
    },
    {
      title: 'Subject-Wise Practice Hub',
      hindi: 'विषयवार प्रश्नों का अभ्यास',
      description:
        'Focused practice drills across Indian Polity, General Science, Economy, History, Geography, and Quantitative Aptitude.'
    },
    {
      title: 'Self-Assessment & Analytics',
      hindi: 'टेस्ट के माध्यम से Self Assessment',
      description:
        'Instant scorecards, accuracy breakdowns, question-by-question solution review, and Option E no-response protection.'
    },
    {
      title: 'Simple & Accessible Interface',
      hindi: 'विद्यार्थियों के लिए सरल और उपयोगी Interface',
      description:
        'Responsive dark-glass examination layout built to stay clear and readable across mobile phones, tablets, and desktops.'
    }
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-10">
      {/* Hero Introduction */}
      <section className="glass-panel p-6 sm:p-10 rounded-3xl border border-[#FF8C32]/25 relative overflow-hidden space-y-5">
        <div className="absolute -top-24 -right-24 w-64 h-64 bg-[#FF8C32]/10 rounded-full blur-3xl pointer-events-none" />

        <div className="text-xs font-mono uppercase tracking-widest text-[#FF8C32] font-bold">
          About Us • Sanskar-X-NarutoQuiz
        </div>

        <h1 className="font-heading text-3xl sm:text-4xl lg:text-5xl font-extrabold text-white leading-tight">
          Welcome to <span className="text-[#FF8C32]">Sanskar-X-NarutoQuiz</span>
        </h1>

        <div className="space-y-4 text-sm sm:text-base text-slate-300 leading-relaxed max-w-3xl">
          <p className="font-medium text-slate-200">
            <strong>Sanskar-X-NarutoQuiz</strong> एक Online Educational Quiz Platform है, जिसका उद्देश्य विद्यार्थियों को पढ़ाई के साथ-साथ अभ्यास और आत्म-मूल्यांकन (Self-Assessment) का अवसर प्रदान करना है।
          </p>
          <p>
            हमारा प्लेटफॉर्म विद्यार्थियों को विभिन्न विषयों के Multiple Choice Questions (MCQs) के माध्यम से अपनी जानकारी और परीक्षा तैयारी को बेहतर बनाने में मदद करता है। Designed for competitive exam aspirants and learners, it pairs distraction-free test simulation with clear post-test review.
          </p>
        </div>

        <div className="pt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setActiveSection('student-new-tests')}
            className="px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs sm:text-sm transition flex items-center gap-2 cursor-pointer"
          >
            <span>Explore Live Tests</span>
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('student-practice')}
            className="px-5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-white font-semibold text-xs sm:text-sm transition flex items-center gap-2 cursor-pointer"
          >
            <BookOpen className="w-4 h-4 text-[#FF8C32]" />
            <span>Start MCQ Practice</span>
          </button>
        </div>
      </section>

      {/* Mission & Vision Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <article className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-4">
          <div className="w-11 h-11 rounded-2xl bg-[#FF8C32]/15 border border-[#FF8C32]/30 flex items-center justify-center text-[#FF8C32]">
            <Target className="w-5 h-5" />
          </div>
          <h2 className="font-heading text-xl sm:text-2xl font-bold text-white">
            हमारा उद्देश्य (Our Mission)
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            हमारा उद्देश्य शिक्षा को सरल, रोचक और सुलभ बनाना है, ताकि विद्यार्थी कहीं भी और कभी भी ऑनलाइन प्रश्नों का अभ्यास कर सकें।
          </p>
          <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
            We strive to make structured MCQ preparation accessible to learners on any device—combining fair evaluation rules with clear explanations so every mistake becomes a step forward.
          </p>
        </article>

        <article className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 space-y-4">
          <div className="w-11 h-11 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <Compass className="w-5 h-5" />
          </div>
          <h2 className="font-heading text-xl sm:text-2xl font-bold text-white">
            हमारा विजन (Our Vision)
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            हम एक ऐसा डिजिटल शैक्षणिक प्लेटफॉर्म बनाना चाहते हैं जहाँ विद्यार्थी अपनी तैयारी को बेहतर बना सकें और नियमित ज्ञान प्राप्त करने की आदत विकसित कर सकें।
          </p>
          <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
            By pairing verified educator-authored assessments with transparent moderation and real performance analytics, we aim to cultivate consistent study habits and exam confidence.
          </p>
        </article>
      </section>

      {/* Platform Features */}
      <section className="glass-panel p-6 sm:p-10 rounded-3xl border border-white/10 space-y-6">
        <div className="space-y-1.5">
          <div className="text-xs font-mono uppercase tracking-wider text-[#FF8C32] font-bold">
            Platform Capabilities
          </div>
          <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white flex items-center gap-2.5">
            <Layers className="w-6 h-6 text-[#FF8C32] shrink-0" />
            <span>हमारी सुविधाएँ (Our Features)</span>
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {features.map((feat, idx) => (
            <div
              key={feat.title}
              className="p-5 rounded-2xl bg-slate-900/70 border border-white/10 space-y-2.5"
            >
              <div className="flex items-center justify-between text-xs font-mono text-[#FF8C32]">
                <span>0{idx + 1}.</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              </div>
              <h3 className="font-heading font-bold text-base text-white">
                {feat.title}
              </h3>
              <p className="text-xs font-semibold text-orange-300/90">{feat.hindi}</p>
              <p className="text-xs text-slate-400 leading-relaxed">{feat.description}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Learn • Practice • Improve Callout */}
      <section className="glass-card p-6 sm:p-8 rounded-3xl border border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-[#FF8C32] font-heading font-extrabold text-lg sm:text-xl">
            <Award className="w-5 h-5 shrink-0" />
            <span>Learn • Practice • Improve</span>
          </div>
          <p className="text-xs sm:text-sm text-slate-300">
            धन्यवाद! — <strong>Team Sanskar-X-NarutoQuiz</strong>. Have feedback or a question for our team?
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveSection('contact')}
          className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-[#FF8C32] hover:text-slate-950 text-white font-bold text-xs sm:text-sm transition flex items-center gap-2 shrink-0 cursor-pointer"
        >
          <Mail className="w-4 h-4" />
          <span>Contact Us</span>
        </button>
      </section>
    </div>
  );
};
