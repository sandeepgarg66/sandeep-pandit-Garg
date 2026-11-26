import React, { useMemo, useState } from 'react';
import { Bookmark, CheckCircle2, Search, Shuffle, XCircle } from 'lucide-react';
import { useQuiz } from '../../context/QuizContext';
import { Question } from '../../types/quiz';

export const StudentPractice: React.FC = () => {
  const { questions, bookmarks, toggleBookmark, isBookmarked, setActiveSection } = useQuiz();
  const [selectedSubject, setSelectedSubject] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [showBookmarkedOnly, setShowBookmarkedOnly] = useState(false);
  const [activePracticeQuestion, setActivePracticeQuestion] = useState<Question | null>(null);
  const [selectedPracticeAnswer, setSelectedPracticeAnswer] = useState<string | null>(null);
  const [showExplanation, setShowExplanation] = useState<boolean>(false);

  const subjects = useMemo(
    () => Array.from(new Set(questions.map(question => question.subject).filter(Boolean))).sort(),
    [questions]
  );
  const filteredQuestions = useMemo(() => {
    const needle = searchTerm.trim().toLocaleLowerCase();
    return questions.filter(question => {
      if (selectedSubject && question.subject !== selectedSubject) return false;
      if (showBookmarkedOnly && !isBookmarked(question.id)) return false;
      if (!needle) return true;
      return [question.statement, question.subject, question.topic]
        .some(value => value.toLocaleLowerCase().includes(needle));
    });
  }, [questions, selectedSubject, searchTerm, showBookmarkedOnly, isBookmarked]);

  const handleStartDrill = (q: Question) => {
    setActivePracticeQuestion(q);
    setSelectedPracticeAnswer(null);
    setShowExplanation(false);
  };

  const handleRandomQuestion = () => {
    if (filteredQuestions.length === 0) return;
    handleStartDrill(filteredQuestions[Math.floor(Math.random() * filteredQuestions.length)]);
  };

  return (
    <div className="space-y-8 max-w-6xl">
      {/* Header */}
      <div>
        <div className="text-xs uppercase tracking-wider text-[#FF8C32] font-semibold mb-1">
          Self-Paced Training Grounds
        </div>
        <h2 className="font-heading text-2xl sm:text-3xl font-extrabold text-white">
          Shinobi Practice Hub
        </h2>
        <div className="p-3.5 rounded-xl bg-slate-900 border border-white/10 text-xs text-slate-300 mt-2 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#FF8C32] shrink-0" />
          <span><strong>Official Examination Rule:</strong> Private practice drills allow unlimited instant re-attempts and reveal explanations immediately. Practice scores do NOT contribute to Global Leaderboard standings.</span>
        </div>
      </div>

      {/* Questions list for selected practice mode */}
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h3 className="font-heading font-bold text-lg text-white">Practice question bank</h3>
            <p className="text-xs text-slate-400 mt-1">Practice answers do not affect official exam scores or leaderboard points.</p>
          </div>
          {questions.length > 0 && (
            <button
              type="button"
              onClick={handleRandomQuestion}
              disabled={filteredQuestions.length === 0}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 disabled:opacity-40 text-slate-950 font-bold text-xs transition"
            >
              <Shuffle className="w-4 h-4" /> Random question
            </button>
          )}
        </div>

        {questions.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,14rem)_auto] gap-3">
            <label className="relative block">
              <span className="sr-only">Search practice questions</span>
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <input
                value={searchTerm}
                onChange={event => setSearchTerm(event.target.value)}
                placeholder="Search questions, topics, or subjects..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#FF8C32]"
              />
            </label>
            <label>
              <span className="sr-only">Filter by subject</span>
              <select
                value={selectedSubject}
                onChange={event => setSelectedSubject(event.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-900 border border-white/10 text-xs text-white focus:outline-none focus:border-[#FF8C32]"
              >
                <option value="">All subjects</option>
                {subjects.map(subject => <option key={subject} value={subject}>{subject}</option>)}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setShowBookmarkedOnly(value => !value)}
              aria-pressed={showBookmarkedOnly}
              className={`inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold transition ${showBookmarkedOnly ? 'border-[#FF8C32] bg-[#FF8C32]/10 text-[#FF8C32]' : 'border-white/10 text-slate-300 hover:text-white'}`}
            >
              <Bookmark className="w-4 h-4" /> Saved ({bookmarks.length})
            </button>
          </div>
        )}

        <div className="space-y-3">
          {filteredQuestions.map((q, idx) => {
            const bookmarked = isBookmarked(q.id);
            return (
              <div
                key={q.id}
                className="p-5 rounded-2xl glass-card border border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4"
              >
                <div className="space-y-1.5 flex-1">
                  <div className="flex items-center gap-2 text-[10px]">
                    <span className="font-bold text-[#FF8C32] uppercase bg-[#FF8C32]/10 px-2 py-0.5 rounded">
                      {q.subject}
                    </span>
                    <span className="text-slate-400">{q.topic}</span>
                    <span className="text-slate-500">•</span>
                    <span className="text-emerald-400 font-mono font-semibold">{q.difficulty}</span>
                  </div>
                  <p className="font-medium text-xs sm:text-sm text-slate-100">
                    {idx + 1}. {q.statement}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                  <button
                    onClick={() => toggleBookmark(q)}
                    className={`p-2 rounded-xl border transition ${
                      bookmarked
                        ? 'border-[#FF8C32] text-[#FF8C32] bg-[#FF8C32]/10'
                        : 'border-white/10 text-slate-400 hover:text-white'
                    }`}
                    title={bookmarked ? 'Remove Bookmark' : 'Bookmark Question'}
                  >
                    <Bookmark className="w-4 h-4" />
                  </button>

                  <button
                    onClick={() => handleStartDrill(q)}
                    className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs shadow transition cursor-pointer"
                  >
                    Solve Now
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {questions.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-slate-900/70 p-6 sm:p-8 text-center space-y-3">
            <p className="text-sm font-semibold text-white">Practice questions are not available yet.</p>
            <p className="max-w-xl mx-auto text-xs leading-relaxed text-slate-400">No verified practice questions have been published for this account. You can browse official assessments that are currently available.</p>
            <button type="button" onClick={() => setActiveSection('student-new-tests')} className="px-4 py-2 rounded-xl bg-[#FF8C32] hover:bg-orange-400 text-slate-950 font-bold text-xs transition">
              Browse assessments
            </button>
          </div>
        ) : filteredQuestions.length === 0 ? (
          <p className="rounded-xl border border-white/10 bg-slate-900/70 p-5 text-center text-xs text-slate-400">No questions match these filters.</p>
        ) : null}
      </div>

      {/* Interactive Practice Question Modal */}
      {activePracticeQuestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B0F19]/80 backdrop-blur-md" role="dialog" aria-modal="true" aria-labelledby="practice-question-title">
          <div className="w-full max-w-2xl bg-slate-900 border border-white/10 rounded-2xl p-6 sm:p-8 space-y-6 shadow-2xl animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-bold text-[#FF8C32]">{activePracticeQuestion.subject}</span>
                <span className="text-slate-500">•</span>
                <span className="text-slate-400">{activePracticeQuestion.topic}</span>
              </div>
              <button
                onClick={() => setActivePracticeQuestion(null)}
                className="text-slate-400 hover:text-white text-xs font-semibold cursor-pointer"
              >
                Close Drill ✕
              </button>
            </div>

            <div className="space-y-2">
                <h4 id="practice-question-title" className="font-heading text-base sm:text-lg font-bold text-white">
                {activePracticeQuestion.statement}
              </h4>
              {activePracticeQuestion.statementHindi && (
                <p className="text-xs text-slate-400 italic">
                  {activePracticeQuestion.statementHindi}
                </p>
              )}
            </div>

            {/* 4 Factual Options (A–D) for Practice */}
            <div className="space-y-2.5">
              {(['A', 'B', 'C', 'D'] as const).map((optKey) => {
                const optText = activePracticeQuestion.options[optKey];
                const isSelected = selectedPracticeAnswer === optKey;
                const isCorrect = optKey === activePracticeQuestion.correctAnswer;
                const showValidation = showExplanation;

                let optClass = 'border-white/10 bg-white/5 hover:border-white/20 text-slate-200';
                if (showValidation) {
                  if (isCorrect) {
                    optClass = 'border-emerald-500 bg-emerald-500/10 text-emerald-200 font-bold';
                  } else if (isSelected) {
                    optClass = 'border-rose-500 bg-rose-500/10 text-rose-200';
                  }
                } else if (isSelected) {
                  optClass = 'border-[#FF8C32] bg-[#FF8C32]/10 text-white font-semibold';
                }

                return (
                  <button
                    key={optKey}
                    onClick={() => {
                      if (!showExplanation) {
                        setSelectedPracticeAnswer(optKey);
                      }
                    }}
                    className={`w-full p-3.5 rounded-xl border text-left text-xs sm:text-sm flex items-center justify-between transition cursor-pointer ${optClass}`}
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-6 h-6 rounded-full border border-white/20 font-mono text-xs font-bold flex items-center justify-center">
                        {optKey}
                      </span>
                      <span>{optText}</span>
                    </div>
                    {showValidation && isCorrect && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                    {showValidation && isSelected && !isCorrect && <XCircle className="w-4 h-4 text-rose-400" />}
                  </button>
                );
              })}
            </div>

            {/* Action Bar */}
            <div className="pt-2 flex items-center justify-between">
              <button
                onClick={() => setShowExplanation(true)}
                disabled={!selectedPracticeAnswer}
                className="px-5 py-2.5 rounded-xl bg-[#FF8C32] hover:bg-orange-400 disabled:opacity-40 text-slate-950 font-bold text-xs transition cursor-pointer"
              >
                Check Answer & Explanation
              </button>

              <button
                onClick={() => toggleBookmark(activePracticeQuestion)}
                className="text-xs text-slate-400 hover:text-[#FF8C32] flex items-center gap-1 font-semibold"
              >
                <Bookmark className="w-4 h-4" />
                <span>{isBookmarked(activePracticeQuestion.id) ? 'Saved' : 'Bookmark'}</span>
              </button>
            </div>

            {/* In-depth Explanation Drawer */}
            {showExplanation && (
              <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/30 text-xs space-y-1.5 animate-in fade-in duration-200">
                <div className="flex items-center gap-1 text-emerald-400 font-bold uppercase tracking-wider text-[11px]">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Explanation:</span>
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {activePracticeQuestion.explanation}
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
