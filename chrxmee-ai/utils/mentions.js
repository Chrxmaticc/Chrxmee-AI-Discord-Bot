// utils/mentions.js
// AI models sometimes emit "@everyone" / "@here". Those must never become real
// pings when the bot posts the model's output, so every AI send path runs the
// text through stripMassPings() and passes one of the allowedMentions presets.

const MASS_PING_RE = /@(everyone|here)\b/gi;

/**
 * Break up @everyone / @here with a zero-width space so Discord renders them
 * as plain text instead of a mass ping.
 * @param {string} text
 * @returns {string}
 */
function stripMassPings(text) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(MASS_PING_RE, (_match, word) => `@\u200b${word}`);
}

/** No pings at all (AI answers, summaries, tool output). */
const NO_MENTIONS = { parse: [], repliedUser: true };

/** Users may be pinged, mass/role pings never (persona replies). */
const USER_MENTIONS = { parse: ["users"], repliedUser: true };

module.exports = { stripMassPings, NO_MENTIONS, USER_MENTIONS };
