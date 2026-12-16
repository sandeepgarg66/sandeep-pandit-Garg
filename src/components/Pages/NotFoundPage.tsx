import React from 'react';
import { Compass, Home, BookOpen, ArrowRight } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';

export const NotFoundPage: React.FC = () => {
  const { setActiveSection } = useQuiz();
  const attemptedPath =
    typeof window !== 'undefined' ? window.location.pathname || '/' : '/';

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-12">
      <div className="glass-panel max-w-lg w-full p-6 sm:p-10 rounded-3xl border border-[#FF8C32]/30 text-center space-y-6 relative overflow-hidden shadow-2xl">
        <div className="absolute -top-20 -right-20 w-56 h-56 bg-[#FF8C32]/10 rounded-full blur-3xl pointer-events-none" />

        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-[#FF8C32]/15 border border-[#FF8C32]/40 flex items-center justify-center mx-auto text-[#FF8C32]">
          <Compass className="w-8 h-8 sm:w-10 sm:h-10" />
        </div>

        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[#FF8C32] text-[11px] font-bold uppercase tracking-wider font-mono">
            <span>404 • Page Not Found</span>
          </div>

          <h1 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
            This Page Does Not Exist
          </h1>

          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            The address you opened could not be matched to any page on Sanskar-X-NarutoQuiz. Use one of the links below to continue practicing or browse published assessments.
          </p>
        </div>

        <div className="p-3 rounded-xl bg-slate-900/80 border border-white/10 text-[11px] text-slate-400 font-mono break-all">
          Requested Path: <span className="text-slate-200">{attemptedPath}</span>
        </div>

        <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => setActiveSection('home')}
            className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:opacity-95 text-slate-950 font-bold text-xs shadow-lg transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <Home className="w-4 h-4" />
            <span>Return to Home</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('student-new-tests')}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold text-xs transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <span>Explore Tests</span>
            <ArrowRight className="w-4 h-4 text-[#FF8C32]" />
          </button>

          <button
            type="button"
            onClick={() => setActiveSection('student-practice')}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 font-semibold text-xs transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <BookOpen className="w-4 h-4 text-[#FF8C32]" />
            <span>Practice Hub</span>
          </button>
        </div>
      </div>
    </div>
  );
};
