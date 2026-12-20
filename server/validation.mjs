import { z } from 'zod';
import { ratingKeys } from '../public/communication.js';
import { HttpError } from './supabase.mjs';

const memo = z.string().trim().max(12000);
export const uuid = z.uuid();
const version = z.number().int().min(1);
const date = z.iso.date();
const rating = z.number().int().min(1).max(5);
export const emailSchema = z.object({ email: z.email().max(254) });
export const otpSchema = emailSchema.extend({ code: z.string().regex(/^\d{6}$/) });
export const menteeSchema = z.object({
  name: z.string().trim().min(1).max(100), context: memo, communication_note: memo,
  ratings: z.partialRecord(z.enum(ratingKeys), rating),
  rated_on: date.nullable(),
});
export const menteeCreateSchema = menteeSchema.extend({
  ratings: z.record(z.enum(ratingKeys), rating), rated_on: date,
});
export const sessionSchema = z.object({
  held_on: date, title: z.string().trim().min(1).max(120),
});
const action = z.object({
  id: uuid, role: z.enum(['mentor', 'mentee']), text: z.string().trim().min(1).max(1200),
  due: date.nullable(), done: z.boolean(),
});
const speaker = z.string().regex(/^(?:\d{1,5}|\?)$/);
const segment = z.object({
  speaker, start: z.number().finite().min(0), end: z.number().finite().min(0), text: z.string().max(10000),
});
export const sessionUpdateSchema = sessionSchema.extend({
  version, summary: memo, situation: memo, goal: memo, options: memo, will: memo,
  mentor_review: memo, communication_review: memo,
  actions: z.array(action).max(100).refine(items => new Set(items.map(item => item.id)).size === items.length),
  segments: z.array(segment).max(5000),
  speaker_roles: z.record(speaker, z.enum(['mentor', 'mentee'])),
});
export const menteeUpdateSchema = menteeSchema.extend({ version });
export const setActionSchema = z.object({ done: z.boolean(), version });
export const approvalSchema = z.object({ approved: z.literal(true) });
export const transcribeSchema = approvalSchema.extend({ version });
export const confirmReviewSchema = sessionUpdateSchema.extend({ review_run: uuid });

export function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, '入力内容を確認してください。');
  return result.data;
}
