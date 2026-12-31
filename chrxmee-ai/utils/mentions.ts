// utils/mentions.ts
// AI models sometimes emit "@everyone" / "@here". Those must never become real
// pings when the bot posts the model's output, so every AI send path runs the
// text through stripMassPings() and passes one of the allowedMentions presets.

import type { MessageMentionOptions } from "discord.js";

const MASS_PING_RE = /@(everyone|here)\b/gi;

/**
 * Break up @everyone / @here with a zero-width space so Discord renders them
 * as plain text instead of a mass ping.
 */
export function stripMassPings(text: string): string;
export function stripMassPings(text: string | null | undefined): string | null | undefined;
export function stripMassPings(text: any): any {
  if (typeof text !== "string" || !text) return text;
  return text.replace(MASS_PING_RE, (_match: string, word: string) => `@\u200b${word}`);
}

/** No pings at all (AI answers, summaries, tool output). */
export const NO_MENTIONS: MessageMentionOptions = { parse: [], repliedUser: true };

/** Users may be pinged, mass/role pings never (persona replies). */
export const USER_MENTIONS: MessageMentionOptions = { parse: ["users"], repliedUser: true };
