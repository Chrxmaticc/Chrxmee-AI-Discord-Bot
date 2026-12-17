const { ActionRowBuilder, StringSelectMenuBuilder, EmbedBuilder } = require("discord.js");
const records = require("./records");
const store = require("./store");

const truncate = (text, max) => String(text || "").slice(0, max);

function controls(guildId, userId, selected) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`protection-panel:${guildId}:${userId}`)
    .setPlaceholder("Choose a protection history view")
    .addOptions(
      { label: "Overview", value: "overview", default: selected === "overview" },
      { label: "Ping history", value: "pings", default: selected === "pings" },
      { label: "Moderation history", value: "moderation", default: selected === "moderation" },
      { label: "Delete user history", value: "delete", default: selected === "delete" }
    );
  return new ActionRowBuilder().addComponents(menu);
}

async function render(client, guildId, target, selected = "overview") {
  const settings = await store.getGuildSettings(guildId);
  let description;
  if (selected === "pings") {
    const history = await records.fetchPingHistory(client, guildId, target.id);
    description = history.length
      ? history.map((row) =>
        `<@${row.actor_id}> → <@${row.target_id}> · <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`
      ).join("\n").slice(0, 4000)
      : "No ping history was found.";
  } else if (selected === "moderation") {
    const history = await records.fetchModerationHistory(client, guildId, target.id);
    description = history.length
      ? history.map((row) =>
        `**${truncate(row.details, 500)}** · <t:${Math.floor(new Date(row.created_at).getTime() / 1000)}:R>`
      ).join("\n").slice(0, 4000)
      : "No moderation actions were found.";
  } else if (selected === "delete") {
    description = `Delete ping and ping-moderation records involving <@${target.id}> from this server? This cannot be undone.`;
  } else {
    const [pings, actions] = await Promise.all([
      records.fetchPingHistory(client, guildId, target.id, 1),
      records.fetchModerationHistory(client, guildId, target.id, 1),
    ]);
    description = [
      `User: <@${target.id}> (\`${target.id}\`)`,
      `Ping protection: ${settings?.ping_protection_enabled ? "enabled" : "disabled"}`,
      `Recent ping records: ${pings.length ? "yes" : "none"}`,
      `Recent moderation actions: ${actions.length ? "yes" : "none"}`,
    ].join("\n");
  }

  const components = [controls(guildId, target.id, selected)];
  if (selected === "delete") {
    const { ButtonBuilder, ButtonStyle } = require("discord.js");
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`protection-purge-confirm:${guildId}:${target.id}`)
        .setLabel("Confirm deletion")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`protection-purge-cancel:${guildId}:${target.id}`)
        .setLabel("Cancel")
        .setStyle(ButtonStyle.Secondary)
    ));
  }

  return {
    embeds: [new EmbedBuilder()
      .setColor(selected === "delete" ? 0xb91c1c : 0x7c7ce0)
      .setTitle(`Ping protection · ${target.username || target.tag || target.id}`)
      .setDescription(description)],
    components,
    allowedMentions: { parse: [] },
  };
}

module.exports = { render };
