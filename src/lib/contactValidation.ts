export interface ContactFormInput {
  fullName: string;
  email: string;
  subject: string;
  message: string;
}

export interface ContactValidationResult {
  valid: boolean;
  errors: Partial<Record<keyof ContactFormInput, string>>;
  sanitized: ContactFormInput;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function validateContactForm(input: Partial<ContactFormInput>): ContactValidationResult {
  const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : '';
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  const message = typeof input.message === 'string' ? input.message.trim() : '';

  const errors: Partial<Record<keyof ContactFormInput, string>> = {};

  if (fullName.length < 2 || fullName.length > 120) {
    errors.fullName = 'कृपया अपना पूरा नाम दर्ज करें (2 से 120 अक्षर)। / Please enter your full name (2–120 characters).';
  }

  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    errors.email = 'कृपया एक मान्य ईमेल एड्रेस दर्ज करें। / Please enter a valid email address.';
  }

  if (subject.length < 3 || subject.length > 180) {
    errors.subject = 'कृपया विषय (Subject) दर्ज करें (3 से 180 अक्षर)। / Please enter a subject (3–180 characters).';
  }

  if (message.length < 10 || message.length > 2000) {
    errors.message = 'कृपया कम से कम 10 अक्षरों का स्पष्ट संदेश लिखें (अधिकतम 2000 अक्षर)। / Please write a message between 10 and 2000 characters.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: { fullName, email, subject, message }
  };
}

/**
 * Returns configured official contact email from environment if provided,
 * or null when not configured (so placeholder text is never misrepresented as real).
 */
export function getConfiguredContactEmail(envEmail?: string): string | null {
  const candidate = typeof envEmail === 'string' ? envEmail.trim() : '';
  if (!candidate || !EMAIL_REGEX.test(candidate)) {
    return null;
  }
  return candidate;
}
