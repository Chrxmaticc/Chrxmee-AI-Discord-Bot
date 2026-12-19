// commands/vibe.js
// Builds an instant queue by mixing search results from several songs,
// artists or genres. A quick radio-style mix on top of normal playback.

const { SlashCommandBuilder, EmbedBuilder, escapeMarkdown } = require("discord.js");
const music = require("./music");

const COLOR = 0x7c7ce0;
const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  voice: "<:voice:1485005132621152358>",
  queue: "<:inbox:1559008785702457445>",
  shuffle: "<:Adaption_Wheel:1526537780229046342>",
  search: "<:Compass_Discover_Icon:1526542192494248067>",
  loading: "<a:emoji_52:1544845538329895032>",
};

const safe = (text, max = 100) => escapeMarkdown(String(text ?? "")).slice(0, max);

function errEmbed(description) {
  return new EmbedBuilder().setColor(0xff0000).setDescription(description);
}

function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function parseSeeds(raw) {
  const seen = new Set();
  const seeds = [];
  for (const part of String(raw || "").split(/[,;\n]+/)) {
    const seed = part.trim().replace(/\s+/g, " ");
    if (!seed) continue;
    const key = seed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    seeds.push(seed);
    if (seeds.length >= 6) break;
  }
  return seeds;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("vibe")
    .setDescription("build an instant music mix from songs, artists or genres")
    .addStringOption((o) =>
      o.setName("seeds")
        .setDescription("songs, artists or genres separated by commas (up to 6)")
        .setRequired(true)
        .setMaxLength(300)
    )
    .addIntegerOption((o) =>
      o.setName("songs")
        .setDescription("how many songs to queue (default: 8)")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(25)
    )
    .addBooleanOption((o) =>
      o.setName("shuffle")
        .setDescription("shuffle the mix before queueing (default: true)")
        .setRequired(false)
    ),

  async execute(interaction) {
    try {
      if (!interaction.guild || !interaction.guildId) {
        return interaction.reply({ content: `${E.error} vibe mixes only work in a server.`, flags: 64 }).catch(() => {});
      }
      await interaction.deferReply();
      const client = interaction.client;
      const seeds = parseSeeds(interaction.options.getString("seeds"));
      if (!seeds.length) {
        return interaction.editReply({ embeds: [errEmbed(`${E.error} give me at least one song, artist or genre.`)] });
      }
      if (!interaction.member?.voice?.channel) {
        return interaction.editReply({ embeds: [errEmbed(`${E.error} you must be in a voice channel.`)] });
      }
      const count = interaction.options.getInteger("songs") || 8;
      const shouldShuffle = interaction.options.getBoolean("shuffle") ?? true;

      await interaction.editReply(`${E.loading} mixing ${seeds.map((s) => `**${safe(s, 30)}**`).join(", ")}...`);

      const results = await Promise.all(
        seeds.map((seed) => music.resolveSearchTracks(client, seed, { limit: count, allowPlaylist: false }))
      );
      const batches = results.map((res) => (res.ok && Array.isArray(res.tracks) ? res.tracks : []));
      const firstError = results.find((res) => !res.ok && res.error)?.error || "";

      // Round-robin between seeds, then dedupe, so every seed is in the mix.
      const seen = new Set();
      const picked = [];
      for (let round = 0; round < count && picked.length < count; round++) {
        for (const batch of batches) {
          const track = batch[round];
          if (!track || !track.encoded) continue;
          const key = track.info?.uri || track.info?.identifier || track.encoded;
          if (seen.has(key)) continue;
          seen.add(key);
          picked.push(track);
          if (picked.length >= count) break;
        }
      }

      if (!picked.length) {
        return interaction.editReply({
          embeds: [errEmbed(`${E.error} could not find playable songs for that mix${firstError ? `: ${safe(firstError, 140)}` : "."}`)],
        });
      }

      const ordered = shouldShuffle ? shuffleArray(picked) : picked;
      const queued = await music.enqueueTracksForInteraction(interaction, ordered, { textChannel: interaction.channel });
      if (!queued.ok) return interaction.editReply({ embeds: [errEmbed(queued.message)] });

      const preview = ordered.slice(0, 8).map((t, i) => {
        const uri = String(t.info?.uri || "");
        const title = safe(t.info?.title || "unknown", 60);
        const link = /^https?:\/\//i.test(uri) && uri.length <= 300 ? `[${title}](${uri.replace(/\)/g, "%29")})` : `**${title}**`;
        return `**${i + 1}.** ${link}${t.info?.author ? ` — **${safe(t.info.author, 30)}**` : ""}`;
      }).join("\n");
      const more = ordered.length > 8 ? `\n-# …and ${ordered.length - 8} more` : "";
      let description = `seeds: ${seeds.map((s) => `**${safe(s, 30)}**`).join(" · ")}\n` +
        `queued **${queued.added}** song(s)${shouldShuffle ? ` ${E.shuffle} shuffled` : ""}.\n\n${preview}${more}`;
      if (description.length > 3900) description = description.slice(0, 3890) + "\n…";
      const embed = new EmbedBuilder()
        .setColor(COLOR)
        .setTitle(`${E.search} Vibe Mix Queued`)
        .setDescription(description)
        .setFooter({ text: queued.started ? "playback started · change filters with /filters" : "added to the queue · change filters with /filters" });
      return interaction.editReply({ content: queued.warning || undefined, embeds: [embed] });
    } catch (err) {
      console.error("[vibe] command failed:", err?.message || err);
      const msg = `${E.error} something went wrong: ${safe(err?.message || err, 180)}`;
      if (interaction.deferred || interaction.replied) return interaction.editReply({ embeds: [errEmbed(msg)] }).catch(() => {});
      return interaction.reply({ content: msg, flags: 64 }).catch(() => {});
    }
  },
};
