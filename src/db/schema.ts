import { relations } from 'drizzle-orm';
import { doublePrecision, integer, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';

// Core users table linked to Firebase Auth UID
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  role: text('role').notNull().default('student'),
  createdAt: timestamp('created_at').defaultNow(),
});

// Teacher-configured per-question marks audit/policy records
export const questionMarkPolicies = pgTable('question_mark_policies', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id)
    .notNull(),
  questionId: text('question_id').notNull(),
  marks: doublePrecision('marks').notNull().default(1),
  updatedAt: timestamp('updated_at').defaultNow(),
});

export const usersRelations = relations(users, ({ many }) => ({
  questionMarkPolicies: many(questionMarkPolicies),
}));

export const questionMarkPoliciesRelations = relations(questionMarkPolicies, ({ one }) => ({
  author: one(users, {
    fields: [questionMarkPolicies.userId],
    references: [users.id],
  }),
}));
