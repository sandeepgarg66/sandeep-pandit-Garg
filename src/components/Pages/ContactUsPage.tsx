import React, { useState } from 'react';
import {
  Mail,
  Globe,
  Send,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  RefreshCw,
  Info
} from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { auth, db } from '../../lib/firebase';
import {
  validateContactForm,
  getConfiguredContactEmail,
  type ContactFormInput
} from '../../lib/contactValidation';
import { useQuiz } from '../../context/QuizContext';

export const ContactUsPage: React.FC = () => {
  const { firebaseUser, setActiveSection } = useQuiz();

  const configuredEmail = getConfiguredContactEmail(
    import.meta.env.VITE_CONTACT_EMAIL as string | undefined
  );

  const [formState, setFormState] = useState<ContactFormInput>({
    fullName: firebaseUser?.displayName || '',
    email: firebaseUser?.email || '',
    subject: '',
    message: ''
  });

  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof ContactFormInput, string>>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<{
    ticketId: string;
    channelLabel: string;
  } | null>(null);

  const handleFieldChange = (field: keyof ContactFormInput, value: string) => {
    setFormState(prev => ({ ...prev, [field]: value }));
    if (fieldErrors[field]) {
      setFieldErrors(prev => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (submitError) setSubmitError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSubmitSuccess(null);

    const validation = validateContactForm(formState);
    if (!validation.valid) {
      setFieldErrors(validation.errors);
      return;
    }

    setIsSubmitting(true);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (auth.currentUser) {
        try {
          const token = await auth.currentUser.getIdToken();
          headers.Authorization = `Bearer ${token}`;
        } catch {
          // Proceed cleanly without token if refresh fails
        }
      }

      // 1. Try existing Express backend endpoint (/api/contact)
      let apiHandled = false;
      try {
        const apiRes = await fetch('/api/contact', {
          method: 'POST',
          headers,
          body: JSON.stringify(validation.sanitized)
        });

        const payload = await apiRes.json().catch(() => ({}));

        if (apiRes.ok && payload?.success) {
          setSubmitSuccess({
            ticketId: String(payload.ticketId || 'API-RECORDED'),
            channelLabel:
              payload.deliveryChannel === 'webhook'
                ? 'Official Support Webhook'
                : 'Verified Support Backend'
          });
          setFormState(prev => ({ ...prev, subject: '', message: '' }));
          apiHandled = true;
        } else if (apiRes.status === 400) {
          setSubmitError(
            typeof payload?.error === 'string'
              ? payload.error
              : 'कृपया सभी फ़ील्ड सही से भरें। (Please check your form entries.)'
          );
          apiHandled = true;
        } else if (apiRes.status !== 404 && apiRes.status !== 503) {
          throw new Error(
            typeof payload?.error === 'string'
              ? payload.error
              : `Server contact error (HTTP ${apiRes.status})`
          );
        }
      } catch (networkOrApiErr) {
        if (
          networkOrApiErr instanceof Error &&
          !networkOrApiErr.message.includes('Failed to fetch') &&
          !networkOrApiErr.message.includes('Unexpected token')
        ) {
          throw networkOrApiErr;
        }
        // Static SPA / 503 fallback -> proceed to validated Firestore contactMessages collection
      }

      if (!apiHandled) {
        // 2. Fallback to existing Firebase Firestore `contactMessages` collection
        const ticketId = `contact-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const record: Record<string, string> = {
          id: ticketId,
          fullName: validation.sanitized.fullName,
          email: validation.sanitized.email,
          subject: validation.sanitized.subject,
          message: validation.sanitized.message,
          status: 'New',
          createdAt: new Date().toISOString()
        };
        if (auth.currentUser?.uid) {
          record.callerUid = auth.currentUser.uid;
        }

        await setDoc(doc(db, 'contactMessages', ticketId), record);

        setSubmitSuccess({
          ticketId,
          channelLabel: 'Support Queue'
        });
        setFormState(prev => ({ ...prev, subject: '', message: '' }));
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'संदेश भेजने में त्रुटि हुई। कृपया कुछ देर बाद पुनः प्रयास करें। (Unable to submit message.)';
      setSubmitError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-8">
      {/* Header */}
      <section className="glass-panel p-6 sm:p-10 rounded-3xl border border-[#FF8C32]/25 space-y-3">
        <div className="text-xs font-mono uppercase tracking-widest text-[#FF8C32] font-bold">
          Contact Us • Sanskar-X-NarutoQuiz
        </div>
        <h1 className="font-heading text-3xl sm:text-4xl font-extrabold text-white">
          Contact Us – <span className="text-[#FF8C32]">Sanskar-X-NarutoQuiz</span>
        </h1>
        <p className="text-sm sm:text-base text-slate-300 max-w-3xl leading-relaxed">
          हमसे संपर्क करने के लिए धन्यवाद! यदि आपको हमारी वेबसाइट, ऑनलाइन टेस्ट, MCQ प्रश्नों या किसी तकनीकी समस्या से संबंधित सहायता चाहिए, तो आप नीचे दिए गए Contact Form के माध्यम से हमसे संपर्क कर सकते हैं।
        </p>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 items-start">
        {/* Left Info Column */}
        <aside className="lg:col-span-2 space-y-5">
          <div className="glass-card p-6 rounded-3xl border border-white/10 space-y-4">
            <h2 className="font-heading text-lg font-bold text-white">
              Contact Information
            </h2>

            <div className="space-y-3 text-xs sm:text-sm">
              <div className="flex items-start gap-3">
                <Globe className="w-4 h-4 text-[#FF8C32] shrink-0 mt-1" />
                <div>
                  <span className="block text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    Website
                  </span>
                  <span className="text-white font-semibold">Sanskar-X-NarutoQuiz</span>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Mail className="w-4 h-4 text-[#FF8C32] shrink-0 mt-1" />
                <div className="min-w-0">
                  <span className="block text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                    Official Email
                  </span>
                  {configuredEmail ? (
                    <a
                      href={`mailto:${configuredEmail}`}
                      className="text-[#FF8C32] hover:underline break-all font-medium"
                    >
                      {configuredEmail}
                    </a>
                  ) : (
                    <div className="space-y-1">
                      <span className="text-slate-200 font-medium block">
                        Direct support email is not published yet
                      </span>
                      <span className="text-[11px] text-slate-400 block leading-relaxed">
                        कृपया सहायता, सुझाव या प्रश्न सुधार के लिए दाईं ओर दिए गए Contact Form का उपयोग करें। (Please use the validated Contact Form beside this panel.)
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-amber-500/10 border border-amber-500/30 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-amber-300">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>Important Note (महत्वपूर्ण सूचना)</span>
            </div>
            <p className="text-amber-100/90 leading-relaxed">
              कृपया Contact Form में अपनी व्यक्तिगत या संवेदनशील जानकारी (जैसे पासवर्ड, OTP, बैंक विवरण आदि) साझा न करें।
            </p>
            <p className="text-slate-300 leading-relaxed">
              Please do not submit passwords, OTPs, or sensitive personal financial information in your support message.
            </p>
          </div>

          <div className="p-5 rounded-3xl bg-slate-900/70 border border-white/10 space-y-2 text-xs text-slate-300">
            <div className="flex items-center gap-2 font-bold text-white">
              <Info className="w-4 h-4 text-sky-400 shrink-0" />
              <span>How Messages Are Delivered</span>
            </div>
            <p className="leading-relaxed text-slate-400">
              Submitted messages are validated and routed securely to our platform support queue for Administrator review.
            </p>
            <button
              type="button"
              onClick={() => setActiveSection('privacy-policy')}
              className="text-[#FF8C32] hover:underline font-semibold inline-block pt-1 cursor-pointer"
            >
              Read Privacy Policy →
            </button>
          </div>
        </aside>

        {/* Right Form Column */}
        <section className="lg:col-span-3 glass-panel p-6 sm:p-8 rounded-3xl border border-white/10 space-y-5">
          <div className="space-y-1">
            <h2 className="font-heading text-xl font-bold text-white">
              Send Us a Message (संपर्क फ़ॉर्म)
            </h2>
            <p className="text-xs text-slate-400">
              हम आपके संदेश की समीक्षा करके यथासंभव शीघ्र उत्तर देने का प्रयास करेंगे।
            </p>
          </div>

          {submitSuccess && (
            <div
              role="status"
              className="p-4 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-100 text-xs space-y-1.5"
            >
              <div className="flex items-center gap-2 font-bold text-emerald-300 text-sm">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Message Submitted Successfully! / संदेश सफलतापूर्वक भेजा गया!</span>
              </div>
              <p className="text-emerald-100/90 leading-relaxed">
                Reference ID: <strong className="font-mono text-white">{submitSuccess.ticketId}</strong> ({submitSuccess.channelLabel})
              </p>
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/40 text-rose-100 text-xs flex items-start gap-2.5"
            >
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{submitError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="contact-full-name" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Full Name *
                </label>
                <input
                  id="contact-full-name"
                  type="text"
                  required
                  value={formState.fullName}
                  onChange={e => handleFieldChange('fullName', e.target.value)}
                  placeholder="Enter your full name"
                  aria-invalid={Boolean(fieldErrors.fullName)}
                  className={`w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border text-sm text-white placeholder-slate-500 focus:outline-none ${
                    fieldErrors.fullName
                      ? 'border-rose-500 focus:border-rose-400'
                      : 'border-white/10 focus:border-[#FF8C32]'
                  }`}
                />
                {fieldErrors.fullName && (
                  <p className="mt-1 text-[11px] text-rose-400">{fieldErrors.fullName}</p>
                )}
              </div>

              <div>
                <label htmlFor="contact-email" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Email Address *
                </label>
                <input
                  id="contact-email"
                  type="email"
                  required
                  value={formState.email}
                  onChange={e => handleFieldChange('email', e.target.value)}
                  placeholder="you@example.com"
                  aria-invalid={Boolean(fieldErrors.email)}
                  className={`w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border text-sm text-white placeholder-slate-500 focus:outline-none ${
                    fieldErrors.email
                      ? 'border-rose-500 focus:border-rose-400'
                      : 'border-white/10 focus:border-[#FF8C32]'
                  }`}
                />
                {fieldErrors.email && (
                  <p className="mt-1 text-[11px] text-rose-400">{fieldErrors.email}</p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="contact-subject" className="block text-xs font-semibold text-slate-200 mb-1.5">
                Subject *
              </label>
              <input
                id="contact-subject"
                type="text"
                required
                value={formState.subject}
                onChange={e => handleFieldChange('subject', e.target.value)}
                placeholder="e.g. Issue with a test question, feedback, or technical inquiry"
                aria-invalid={Boolean(fieldErrors.subject)}
                className={`w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border text-sm text-white placeholder-slate-500 focus:outline-none ${
                  fieldErrors.subject
                    ? 'border-rose-500 focus:border-rose-400'
                    : 'border-white/10 focus:border-[#FF8C32]'
                }`}
              />
              {fieldErrors.subject && (
                <p className="mt-1 text-[11px] text-rose-400">{fieldErrors.subject}</p>
              )}
            </div>

            <div>
              <label htmlFor="contact-message" className="block text-xs font-semibold text-slate-200 mb-1.5">
                Your Message *
              </label>
              <textarea
                id="contact-message"
                rows={5}
                required
                value={formState.message}
                onChange={e => handleFieldChange('message', e.target.value)}
                placeholder="Write your question, test feedback, or technical issue details here..."
                aria-invalid={Boolean(fieldErrors.message)}
                className={`w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border text-sm text-white placeholder-slate-500 focus:outline-none leading-relaxed ${
                  fieldErrors.message
                    ? 'border-rose-500 focus:border-rose-400'
                    : 'border-white/10 focus:border-[#FF8C32]'
                }`}
              />
              {fieldErrors.message && (
                <p className="mt-1 text-[11px] text-rose-400">{fieldErrors.message}</p>
              )}
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] text-slate-400">
                All fields marked * are required.
              </span>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#EA580C] to-[#FF8C32] hover:opacity-95 disabled:opacity-50 text-slate-950 font-bold text-xs sm:text-sm shadow-lg transition flex items-center gap-2 cursor-pointer"
              >
                {isSubmitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Sending Message...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Submit Message</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
};
