import React from 'react';
import { Flame, Mail, Globe } from 'lucide-react';
import { useQuiz } from '../context/QuizContext';
import { getConfiguredContactEmail } from '../lib/contactValidation';

export const Footer: React.FC = () => {
  const { setActiveSection, setSelectedTestCategory } = useQuiz();
  const configuredEmail = getConfiguredContactEmail(
    import.meta.env.VITE_CONTACT_EMAIL as string | undefined
  );

  const navigate = (e: React.MouseEvent, section: string) => {
    e.preventDefault();
    if (section === 'student-new-tests') {
      setSelectedTestCategory('All');
    }
    setActiveSection(section);
  };

  return (
    <footer className="w-full max-w-full overflow-hidden bg-[#0B0F19] text-slate-400 border-t border-white/10 text-xs">
      {/* Top Ninja Banner */}
      <div className="bg-gradient-to-r from-orange-950/40 via-slate-900 to-orange-950/40 py-3.5 px-3 text-center border-b border-white/5">
        <p className="font-mono text-[11px] sm:text-xs text-[#FF8C32] tracking-wider leading-relaxed">
          ⚡ "A TRUE SHINOBI NEVER GIVES UP ON EXCELLENCE." — STANDARDIZED OMR EVALUATION ENGINE
        </p>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8 mb-12">
          {/* Col 1: Brand & Moto */}
          <div className="space-y-3">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#FF8C32] flex items-center justify-center text-slate-950 font-bold">
                <Flame className="w-5 h-5 fill-slate-950" />
              </div>
              <span className="font-heading font-extrabold text-base text-white">
                Sanskar-X-NarutoQuiz
              </span>
            </div>
            <p className="text-slate-400 leading-relaxed text-xs">
              An online educational MCQ quiz platform engineered for structured practice, subject-wise evaluation, and competitive test preparation with 5-option OMR standards.
            </p>
            <div className="pt-2 text-[11px] text-[#FF8C32] font-semibold">
              Learn • Practice • Improve
            </div>
          </div>

          {/* Col 2: Navigation Links */}
          <div>
            <h4 className="font-heading text-xs uppercase tracking-wider text-white font-bold mb-4">
              Examination Modules
            </h4>
            <ul className="space-y-2">
              <li>
                <a
                  href="/new-tests"
                  onClick={e => navigate(e, 'student-new-tests')}
                  className="hover:text-[#FF8C32] transition text-left inline-block"
                >
                  Daily & Weekly Tests
                </a>
              </li>
              <li>
                <a
                  href="/practice"
                  onClick={e => navigate(e, 'student-practice')}
                  className="hover:text-[#FF8C32] transition text-left inline-block"
                >
                  Subject-wise Practice Hub
                </a>
              </li>
              <li>
                <a
                  href="/leaderboard"
                  onClick={e => navigate(e, 'student-leaderboard')}
                  className="hover:text-[#FF8C32] transition text-left inline-block"
                >
                  Daily & Global Leaderboards
                </a>
              </li>
              <li>
                <a
                  href="/student/performance"
                  onClick={e => navigate(e, 'student-performance')}
                  className="hover:text-[#FF8C32] transition text-left inline-block"
                >
                  Performance Analytics
                </a>
              </li>
              <li>
                <a
                  href="/student/bookmarks"
                  onClick={e => navigate(e, 'student-bookmarks')}
                  className="hover:text-[#FF8C32] transition text-left inline-block"
                >
                  Bookmarked Question Vault
                </a>
              </li>
            </ul>
          </div>

          {/* Col 3: Information & Policies */}
          <div>
            <h4 className="font-heading text-xs uppercase tracking-wider text-white font-bold mb-4">
              Platform & Policies
            </h4>
            <ul className="space-y-2 text-slate-400">
              <li>
                <a
                  href="/about"
                  onClick={e => navigate(e, 'about')}
                  className="hover:text-[#FF8C32] transition inline-block"
                >
                  About Us (हमारे बारे में)
                </a>
              </li>
              <li>
                <a
                  href="/contact"
                  onClick={e => navigate(e, 'contact')}
                  className="hover:text-[#FF8C32] transition inline-block"
                >
                  Contact Us (संपर्क करें)
                </a>
              </li>
              <li>
                <a
                  href="/privacy-policy"
                  onClick={e => navigate(e, 'privacy-policy')}
                  className="hover:text-[#FF8C32] transition inline-block"
                >
                  Privacy Policy (गोपनीयता नीति)
                </a>
              </li>
              <li className="pt-1 text-slate-500">• One Candidate, One Attempt Policy</li>
              <li className="text-slate-500">• Option E (No Response) Rule</li>
            </ul>
          </div>

          {/* Col 4: Honest Contact Details */}
          <div>
            <h4 className="font-heading text-xs uppercase tracking-wider text-white font-bold mb-4">
              Support & Contact
            </h4>
            <ul className="space-y-2.5 text-xs">
              <li className="flex items-start gap-2">
                <Globe className="w-4 h-4 text-[#FF8C32] shrink-0 mt-0.5" />
                <span className="text-slate-300">Sanskar-X-NarutoQuiz Online Learning Portal</span>
              </li>
              <li className="flex items-start gap-2">
                <Mail className="w-4 h-4 text-[#FF8C32] shrink-0 mt-0.5" />
                {configuredEmail ? (
                  <a
                    href={`mailto:${configuredEmail}`}
                    className="text-slate-300 hover:text-[#FF8C32] break-all transition"
                  >
                    {configuredEmail}
                  </a>
                ) : (
                  <div className="space-y-1">
                    <span className="text-slate-300 block">
                      Support inquiries are handled via our online Contact Form.
                    </span>
                    <a
                      href="/contact"
                      onClick={e => navigate(e, 'contact')}
                      className="text-[#FF8C32] hover:underline font-semibold inline-block"
                    >
                      Use Contact Us Form →
                    </a>
                  </div>
                )}
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Copyright & Essential Links */}
        <div className="pt-8 border-t border-white/5 flex flex-wrap items-center justify-between gap-4 text-[11px] text-slate-400">
          <span>© {new Date().getFullYear()} Sanskar-X-NarutoQuiz. All rights reserved.</span>

          <nav aria-label="Footer legal and informational navigation" className="flex flex-wrap items-center gap-3 font-medium">
            <a
              href="/about"
              onClick={e => navigate(e, 'about')}
              className="hover:text-[#FF8C32] transition"
            >
              About Us
            </a>
            <span aria-hidden="true" className="text-slate-600">|</span>
            <a
              href="/contact"
              onClick={e => navigate(e, 'contact')}
              className="hover:text-[#FF8C32] transition"
            >
              Contact Us
            </a>
            <span aria-hidden="true" className="text-slate-600">|</span>
            <a
              href="/privacy-policy"
              onClick={e => navigate(e, 'privacy-policy')}
              className="hover:text-[#FF8C32] transition"
            >
              Privacy Policy
            </a>
          </nav>

          <span className="text-slate-500">Learn • Practice • Improve</span>
        </div>
      </div>
    </footer>
  );
};
