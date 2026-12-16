/* cogs/moderation/discordAutoMod.js — sync our automod config to Discord's native AutoMod rules */

const {
  AutoModerationRuleEventType,
  AutoModerationRuleTriggerType,
  AutoModerationActionType,
  AutoModerationRuleKeywordPresetType,
} = require('discord.js');

const PREFIX = 'chromed:';

const PRESET_MAP = {
  profanity: AutoModerationRuleKeywordPresetType.Profanity,
  sexual: AutoModerationRuleKeywordPresetType.SexualContent,
  slurs: AutoModerationRuleKeywordPresetType.Slurs,
};

function buildActions(config) {
  const actions = [{ type: AutoModerationActionType.BlockMessage }];
  const mode = config.discordAutomodAction || 'block';
  if (mode === 'timeout') {
    actions.push({ type: AutoModerationActionType.Timeout, metadata: { durationSeconds: 600 } });
  } else if (mode === 'alert') {
    const channelId = config.discordAutomodAlertChannel || config.logChannel;
    if (channelId) {
      actions.push({ type: AutoModerationActionType.SendAlertMessage, metadata: { channel: channelId } });
    } else {
      actions.push({ type: AutoModerationActionType.Timeout, metadata: { durationSeconds: 300 } });
    }
  }
  return actions;
}

function desiredRules(config) {
  const exemptRoles = [...new Set([
    ...(config.immuneRoles || []),
    ...(config.automodIgnoreRoles || []),
  ])];
  const exemptChannels = [...new Set(config.automodIgnoreChannels || [])];
  const common = {
    eventType: AutoModerationRuleEventType.MessageSend,
    actions: buildActions(config),
    enabled: true,
    exemptRoles,
    exemptChannels,
  };

  const rules = [];

  const keywords = (config.discordAutomodKeywords || [])
    .map(k => String(k || '').trim())
    .filter(Boolean)
    .slice(0, 1000);
  if (keywords.length) {
    rules.push({
      ...common,
      name: `${PREFIX} keywords`,
      triggerType: AutoModerationRuleTriggerType.Keyword,
      triggerMetadata: { keywordFilter: keywords },
    });
  }

  const presets = [...new Set((config.discordAutomodPresets || [])
    .map(p => PRESET_MAP[String(p || '').toLowerCase()])
    .filter(Boolean))];
  if (presets.length) {
    rules.push({
      ...common,
      name: `${PREFIX} presets`,
      triggerType: AutoModerationRuleTriggerType.KeywordPreset,
      triggerMetadata: { presets },
    });
  }

  if (config.discordAutomodSpam !== false) {
    rules.push({
      ...common,
      name: `${PREFIX} spam`,
      triggerType: AutoModerationRuleTriggerType.Spam,
    });
  }

  const mentionLimit = Math.max(1, Math.min(100, Number(config.discordAutomodMentionLimit) || 6));
  rules.push({
    ...common,
    name: `${PREFIX} mentions`,
    triggerType: AutoModerationRuleTriggerType.MentionSpam,
    triggerMetadata: { mentionTotalLimit: mentionLimit, mentionRaidProtectionEnabled: true },
  });

  return rules;
}

function friendlyError(err) {
  const msg = err?.message || String(err);
  if (/missing permissions/i.test(msg)) {
    return "i need the 'manage server' permission to manage discord automod.";
  }
  return msg.slice(0, 200);
}

async function sync(guild, config) {
  if (!guild) return { ok: false, error: 'this only works in a server.' };
  if (!guild.autoModerationRules) {
    return { ok: false, error: 'discord automod is not available here.' };
  }

  let existing;
  try {
    existing = await guild.autoModerationRules.fetch({ force: true });
  } catch (err) {
    return { ok: false, error: friendlyError(err) };
  }

  const ours = existing.filter(r => String(r.name || '').startsWith(PREFIX));

  if (!config.discordAutomodEnabled) {
    let removed = 0;
    for (const rule of ours.values()) {
      try {
        await guild.autoModerationRules.delete(rule.id, 'chromed automod disabled');
        removed++;
      } catch (err) {
        return { ok: false, error: friendlyError(err) };
      }
    }
    return {
      ok: true,
      count: 0,
      message: removed ? `removed ${removed} discord automod rule(s).` : 'discord automod is off.',
    };
  }

  try {
    const wanted = desiredRules(config);
    const wantedNames = new Set(wanted.map(r => r.name));

    for (const rule of ours.values()) {
      if (!wantedNames.has(rule.name)) {
        await guild.autoModerationRules.delete(rule.id, 'chromed automod sync');
      }
    }

    let count = 0;
    for (const rule of wanted) {
      const found = ours.find(r => r.name === rule.name);
      if (found) {
        await guild.autoModerationRules.edit(found.id, rule);
      } else {
        await guild.autoModerationRules.create({ ...rule, reason: 'chromed automod sync' });
      }
      count++;
    }
    return { ok: true, count, message: `synced ${count} discord automod rule(s).` };
  } catch (err) {
    return { ok: false, error: friendlyError(err) };
  }
}

module.exports = { sync, desiredRules, buildActions, PRESET_MAP, PREFIX };
