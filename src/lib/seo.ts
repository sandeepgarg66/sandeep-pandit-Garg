export interface PageSeoMetadata {
  title: string;
  description: string;
  path: string;
}

const DEFAULT_SEO: PageSeoMetadata = {
  title: 'Sanskar-X-NarutoQuiz | Premium MCQ Examination Platform',
  description:
    'Prepare Smarter, Perform Better. High-stakes MCQ examination platform for competitive tests with Daily, Weekly, Mock and PYQ assessments.',
  path: '/'
};

const SECTION_SEO_MAP: Record<string, PageSeoMetadata> = {
  home: DEFAULT_SEO,
  about: {
    title: 'About Us – Sanskar-X-NarutoQuiz | Online MCQ Practice Platform',
    description:
      'Discover Sanskar-X-NarutoQuiz, an online educational MCQ quiz platform helping students practice subject-wise questions, attempt tests, and evaluate their preparation.',
    path: '/about'
  },
  contact: {
    title: 'Contact Us – Sanskar-X-NarutoQuiz | Support & Feedback',
    description:
      'Get in touch with the Sanskar-X-NarutoQuiz team for assistance with online MCQ tests, practice questions, or technical support.',
    path: '/contact'
  },
  'privacy-policy': {
    title: 'Privacy Policy – Sanskar-X-NarutoQuiz | Data & Cookie Practices',
    description:
      'Read the Privacy Policy of Sanskar-X-NarutoQuiz covering information collection, usage, cookies, security practices, and planned advertising disclosures.',
    path: '/privacy-policy'
  },
  'student-new-tests': {
    title: 'Live & Upcoming Tests – Sanskar-X-NarutoQuiz',
    description:
      'Explore published Daily, Weekly, Mock, Chapter, Subject-wise, and PYQ MCQ assessments on Sanskar-X-NarutoQuiz.',
    path: '/new-tests'
  },
  'student-practice': {
    title: 'Subject-wise Practice Hub – Sanskar-X-NarutoQuiz',
    description:
      'Practice chapter-wise and subject-wise MCQs with instant explanations and revision tools on Sanskar-X-NarutoQuiz.',
    path: '/practice'
  },
  'student-leaderboard': {
    title: 'Leaderboard Arena – Sanskar-X-NarutoQuiz',
    description:
      'View verified Daily, Weekly, and Global rankings based on official test attempts on Sanskar-X-NarutoQuiz.',
    path: '/leaderboard'
  },
  'not-found': {
    title: '404: Page Not Found – Sanskar-X-NarutoQuiz',
    description:
      'The requested page could not be found on Sanskar-X-NarutoQuiz.',
    path: '/404'
  }
};

export function getSeoForSection(section: string): PageSeoMetadata {
  return SECTION_SEO_MAP[section] || DEFAULT_SEO;
}

function upsertMetaTag(attr: 'name' | 'property', key: string, content: string) {
  if (typeof document === 'undefined') return;
  let el = document.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(url: string) {
  if (typeof document === 'undefined') return;
  let link = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', url);
}

export function applyPageSeo(section: string): void {
  if (typeof document === 'undefined') return;
  const seo = getSeoForSection(section);

  document.title = seo.title;
  upsertMetaTag('name', 'description', seo.description);
  upsertMetaTag('property', 'og:title', seo.title);
  upsertMetaTag('property', 'og:description', seo.description);

  if (typeof window !== 'undefined') {
    const canonicalUrl = `${window.location.origin}${seo.path}`;
    upsertMetaTag('property', 'og:url', canonicalUrl);
    upsertCanonicalLink(canonicalUrl);
  }
}
