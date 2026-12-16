import React from 'react';
import { Clock, Calendar, Award, FileText, Layers, BookMarked, ArrowUpRight } from 'lucide-react';
import { useQuiz } from '../context/QuizContext';
import { TestCategory } from '../types/quiz';
import { countReadyPublishedTestsByCategory } from '../lib/studentMetrics';
import { filterEligibleCandidatePublishedTests } from '../lib/testEligibility';

interface CategoryCard {
  id: TestCategory;
  title: string;
  subtitle: string;
  description: string;
  icon: React.ElementType;
  color: string;
}

export const QuickCategories: React.FC = () => {
  const {
    setActiveSection,
    setSelectedTestCategory,
    tests,
    demoTests,
    isDemoMode,
    dataLoading,
    dataError
  } = useQuiz();

  const categories: CategoryCard[] = [
    {
      id: 'Daily Test',
      title: 'Daily Tests',
      subtitle: 'प्रतिदिन अभ्यास',
      description: 'Short timed drills for daily revision and consistent score tracking.',
      icon: Clock,
      color: 'text-orange-400'
    },
    {
      id: 'Weekly Test',
      title: 'Weekly Tests',
      subtitle: 'साप्ताहिक परीक्षा',
      description: 'Comprehensive sectional assessments designed for weekly revision and consolidation.',
      icon: Calendar,
      color: 'text-amber-400'
    },
    {
      id: 'Mock Test',
      title: 'Mock Tests',
      subtitle: 'सम्पूर्ण मॉक टेस्ट',
      description: 'Timed full-length assessments with configurable question weights and negative marking.',
      icon: Award,
      color: 'text-rose-400'
    },
    {
      id: 'PYQ Test',
      title: 'Previous Year Questions (PYQ)',
      subtitle: 'विगत वर्ष प्रश्न',
      description: 'Question sets modeled on previous exam papers with explanations and answer review.',
      icon: FileText,
      color: 'text-sky-400'
    },
    {
      id: 'Chapter Test',
      title: 'Chapter Tests',
      subtitle: 'अध्याय-वार टेस्ट',
      description: 'Focused micro-tests targeting specific chapters, concepts, or formulas.',
      icon: Layers,
      color: 'text-emerald-400'
    },
    {
      id: 'Subject-wise Test',
      title: 'Subject-wise Tests',
      subtitle: 'विषय-वार टेस्ट',
      description: 'Focused evaluations organized by individual curriculum subjects.',
      icon: BookMarked,
      color: 'text-purple-400'
    }
  ];

  const handleSelectCategory = (category: TestCategory) => {
    setSelectedTestCategory(category);
    setActiveSection('student-new-tests');
  };

  const handleViewAllTests = () => {
    setSelectedTestCategory('All');
    setActiveSection('student-new-tests');
  };

  const isLoadingInitial = dataLoading && tests.length === 0;
  const isErrorInitial = !dataLoading && Boolean(dataError) && tests.length === 0;

  const eligibleLiveTests = filterEligibleCandidatePublishedTests(tests);

  return (
    <section className="w-full max-w-full overflow-hidden py-10 sm:py-14 bg-[#0B0F19]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <div className="text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1">
              Examination Modules
            </div>
            <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
              Quick Access Categories
            </h2>
          </div>
          <button
            type="button"
            onClick={handleViewAllTests}
            className="text-xs text-slate-300 hover:text-[#FF8C32] transition flex items-center gap-1 font-semibold cursor-pointer rounded-lg px-2 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
          >
            <span>View All Tests</span>
            <ArrowUpRight className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {categories.map((cat) => {
            const Icon = cat.icon;
            const liveCount = countReadyPublishedTestsByCategory(eligibleLiveTests, cat.id);
            const demoCount = isDemoMode
              ? countReadyPublishedTestsByCategory(demoTests, cat.id)
              : 0;
            const hasReadyTests = liveCount + demoCount > 0;
            const countLabel =
              isLoadingInitial && demoCount === 0
                ? 'Loading…'
                : demoCount > 0 && liveCount > 0
                ? `${liveCount} Live • ${demoCount} Demo`
                : demoCount > 0
                ? `${demoCount} Demo`
                : isErrorInitial
                ? '—'
                : `${liveCount} Available`;

            const cardBody = (
              <>
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div
                      className={`w-12 h-12 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center transition ${
                        hasReadyTests ? 'group-hover:scale-110' : 'opacity-70'
                      }`}
                    >
                      <Icon className={`w-6 h-6 ${cat.color}`} />
                    </div>
                    <span
                      className={`font-mono text-xs px-2.5 py-1 rounded-full border ${
                        demoCount > 0 && liveCount === 0
                          ? 'bg-amber-500/15 text-amber-300 border-amber-400/40'
                          : hasReadyTests
                          ? 'bg-[#FF8C32]/10 text-[#FF8C32] border-[#FF8C32]/30'
                          : 'bg-white/5 text-slate-400 border-white/10'
                      }`}
                    >
                      {countLabel}
                    </span>
                  </div>

                  <h3
                    className={`font-heading text-lg font-bold transition ${
                      hasReadyTests
                        ? 'text-white group-hover:text-[#FF8C32]'
                        : 'text-slate-200'
                    }`}
                  >
                    {cat.title}
                  </h3>
                  <div className="text-xs text-[#FF8C32]/80 font-medium mt-0.5">
                    {cat.subtitle}
                  </div>
                  <p className="text-xs text-slate-400 mt-2.5 leading-relaxed">
                    {cat.description}
                  </p>
                </div>

                {hasReadyTests ? (
                  <div className="pt-4 mt-4 border-t border-white/5 flex items-center justify-between text-xs text-slate-200 font-semibold group-hover:text-[#FF8C32]">
                    <span>
                      {liveCount === 0 && demoCount > 0
                        ? `Try ${cat.id} Demo`
                        : `Explore ${cat.title}`}
                    </span>
                    <ArrowUpRight className="w-4 h-4 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition" />
                  </div>
                ) : (
                  <div className="pt-4 mt-4 border-t border-white/5 flex items-center justify-between text-xs text-slate-500 font-medium">
                    <span>
                      {isLoadingInitial
                        ? 'Checking availability…'
                        : isErrorInitial
                        ? 'Temporarily unavailable'
                        : 'Coming soon — no tests available yet'}
                    </span>
                  </div>
                )}
              </>
            );

            if (hasReadyTests) {
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => handleSelectCategory(cat.id)}
                  className="glass-card p-6 rounded-2xl cursor-pointer group transition-all duration-200 flex flex-col justify-between text-left w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF8C32]"
                >
                  {cardBody}
                </button>
              );
            }

            return (
              <div
                key={cat.id}
                aria-disabled="true"
                className="glass-card p-6 rounded-2xl border border-white/5 opacity-80 flex flex-col justify-between text-left cursor-default"
              >
                {cardBody}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

