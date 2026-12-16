import test from 'node:test';
import assert from 'node:assert/strict';
import { validateContactForm, getConfiguredContactEmail } from './contactValidation';
import { getSeoForSection } from './seo';

test('validateContactForm rejects empty or invalid inputs with bilingual messages', () => {
  const invalid = validateContactForm({
    fullName: 'A',
    email: 'not-an-email',
    subject: 'Hi',
    message: 'Short'
  });

  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.fullName);
  assert.ok(invalid.errors.email);
  assert.ok(invalid.errors.subject);
  assert.ok(invalid.errors.message);
});

test('validateContactForm accepts valid input and trims whitespace', () => {
  const result = validateContactForm({
    fullName: '  Sanskar Sharma  ',
    email: '  sanskar@example.com ',
    subject: '  Question bank query ',
    message: '  I would like help accessing the Indian Polity practice set.  '
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, {});
  assert.equal(result.sanitized.fullName, 'Sanskar Sharma');
  assert.equal(result.sanitized.email, 'sanskar@example.com');
  assert.equal(result.sanitized.subject, 'Question bank query');
});

test('getConfiguredContactEmail returns null for empty or invalid placeholder strings', () => {
  assert.equal(getConfiguredContactEmail(''), null);
  assert.equal(getConfiguredContactEmail('[अपना आधिकारिक ईमेल यहाँ लिखें]'), null);
  assert.equal(getConfiguredContactEmail('support@sanskarquiz.org'), 'support@sanskarquiz.org');
});

test('getSeoForSection provides dedicated titles, descriptions, and paths for About, Contact, and Privacy Policy', () => {
  const about = getSeoForSection('about');
  assert.equal(about.path, '/about');
  assert.match(about.title, /About Us/i);
  assert.ok(about.description.length >= 80);

  const contact = getSeoForSection('contact');
  assert.equal(contact.path, '/contact');
  assert.match(contact.title, /Contact Us/i);

  const privacy = getSeoForSection('privacy-policy');
  assert.equal(privacy.path, '/privacy-policy');
  assert.match(privacy.title, /Privacy Policy/i);
});
