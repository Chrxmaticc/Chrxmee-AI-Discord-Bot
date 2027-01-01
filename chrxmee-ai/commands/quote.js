const { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder } = require("discord.js");
const { createCanvas, loadImage } = require("@napi-rs/canvas");

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  angry: "<:angry_cry:1526029511882440744>",
};

const ACCENT = "#7c7ce0";

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let current = "";
  let clipped = false;
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !current) {
      if (ctx.measureText(next).width > maxWidth && !current) {
        // single very long word: hard split
        let rest = word;
        while (rest.length && lines.length < maxLines) {
          let cut = rest.length;
          while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut -= 1;
          const piece = rest.slice(0, cut);
          rest = rest.slice(cut);
          if (current && ctx.measureText(`${current} ${piece}`).width <= maxWidth) {
            current = `${current} ${piece}`;
          } else {
            if (current) { lines.push(current); current = ""; }
            lines.push(piece);
          }
        }
        if (rest) clipped = true;
        continue;
      }
      current = next;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) { clipped = true; break; }
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  else if (current) clipped = true;
  if (clipped && lines.length) {
    const last = lines[lines.length - 1];
    let trimmed = last;
    while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) trimmed = trimmed.slice(0, -1);
    lines[lines.length - 1] = `${trimmed.replace(/\s+$/, "")}…`;
  }
  return lines;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("quote")
    .setDescription("turn a message into a sleek quote card")
    .addStringOption((opt) =>
      opt
        .setName("text")
        .setDescription("the message to quote")
        .setRequired(true)
        .setMaxLength(600)
    )
    .addUserOption((opt) =>
      opt
        .setName("user")
        .setDescription("whose pfp and name to use (defaults to you)")
        .setRequired(false)
    ),

  async execute(interaction) {
    const text = interaction.options.getString("text");
    const target = interaction.options.getUser("user") || interaction.user;
    const requester = interaction.user;

    // media consent: another user's avatar and name need their opt-in first
    if (target && target.id !== requester.id && !target.bot) {
      try {
        const { hasMediaConsent } = require("../utils/preferences");
        const allowed = await hasMediaConsent(interaction.client?.pool, target.id);
        if (!allowed) {
          const content = `${E.error} **${target.username}** has not allowed media consent yet. they can allow it with \`/preference media-consent allowed:true\`.`;
          if (interaction.deferred || interaction.replied) return interaction.editReply({ content }).catch(() => {});
          return interaction.reply({ content, flags: 64 }).catch(() => {});
        }
      } catch {}
    }

    const isButtonSim = interaction.isButton && interaction.isButton();
    if (!isButtonSim) {
      try { await interaction.deferReply(); } catch {}
    }

    try {
      const width = 900;
      const height = 420;
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");

      // dark card background with a soft accent glow
      ctx.fillStyle = "#0d0d14";
      ctx.fillRect(0, 0, width, height);
      const glow = ctx.createRadialGradient(100, 40, 20, 100, 40, 520);
      glow.addColorStop(0, "rgba(124, 124, 224, 0.35)");
      glow.addColorStop(1, "rgba(13, 13, 20, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // rounded card
      const pad = 22;
      roundRect(ctx, pad, pad, width - pad * 2, height - pad * 2, 28);
      const card = ctx.createLinearGradient(0, 0, width, height);
      card.addColorStop(0, "#1b1b2b");
      card.addColorStop(1, "#111118");
      ctx.fillStyle = card;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.stroke();

      // accent bar
      roundRect(ctx, pad, pad, 10, height - pad * 2, 6);
      ctx.fillStyle = ACCENT;
      ctx.fill();

      // avatar
      const pfpUrl = target.displayAvatarURL({ extension: "png", size: 256 });
      const pfp = await loadImage(pfpUrl);
      const pfpSize = 104;
      const pfpX = 74;
      const pfpY = 78;
      ctx.save();
      ctx.beginPath();
      ctx.arc(pfpX + pfpSize / 2, pfpY + pfpSize / 2, pfpSize / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(pfp, pfpX, pfpY, pfpSize, pfpSize);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(pfpX + pfpSize / 2, pfpY + pfpSize / 2, pfpSize / 2 + 3, 0, Math.PI * 2);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 4;
      ctx.stroke();

      // quote mark
      ctx.fillStyle = "rgba(124, 124, 224, 0.75)";
      ctx.font = "bold 150px Georgia, serif";
      ctx.textBaseline = "top";
      ctx.fillText("“", 630, 20);

      // quote text — shrink the font until it fits on the card
      const textX = 214;
      const textMaxWidth = width - textX - 64;
      const maxTextHeight = 210;
      const maxLines = 5;
      let fontSize = 36;
      let lines = [];
      while (fontSize >= 22) {
        ctx.font = `bold ${fontSize}px sans-serif`;
        lines = wrapLines(ctx, text, textMaxWidth, maxLines);
        if (lines.length <= maxLines && lines.length * (fontSize + 12) <= maxTextHeight) break;
        fontSize -= 2;
      }
      ctx.fillStyle = "#f2f2fa";
      ctx.textBaseline = "middle";
      const lineHeight = fontSize + 12;
      const blockHeight = lines.length * lineHeight;
      const startY = 150 - blockHeight / 2 + lineHeight / 2;
      lines.forEach((line, i) => {
        ctx.fillText(line, textX, startY + i * lineHeight);
      });

      // name row
      const displayName = target.globalName || target.username || "unknown";
      ctx.fillStyle = ACCENT;
      ctx.font = "bold 22px sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(`— ${displayName}`.slice(0, 40), textX, height - 86);
      ctx.fillStyle = "rgba(242, 242, 250, 0.55)";
      ctx.font = "16px sans-serif";
      ctx.fillText(`@${target.username}`.slice(0, 60), textX + 4, height - 58);

      // small badge
      ctx.font = "bold 14px sans-serif";
      ctx.textAlign = "right";
      ctx.fillStyle = "rgba(242, 242, 250, 0.6)";
      ctx.fillText("chromed quote · fake", width - 54, height - 62);
      ctx.fillStyle = "rgba(242, 242, 250, 0.35)";
      ctx.font = "12px sans-serif";
      ctx.fillText("not a real message", width - 54, height - 42);
      ctx.textAlign = "left";

      const buffer = canvas.toBuffer("image/png");
      const attachment = new AttachmentBuilder(buffer, { name: "quote.png" });

      const embed = new EmbedBuilder()
        .setColor(0x7c7ce0)
        .setTitle(`${E.ai} quote card`)
        .setDescription(`${E.success} here's your quote card.`)
        .setImage("attachment://quote.png")
        .addFields({
          name: "disclaimer",
          value: "this is a **fake quote** made by chromed. do not use it to defame people or you will be **blacklisted**. if someone uses it to harass or mislead, report them to the server admins.",
          inline: false,
        })
        .setFooter({ text: "chromed quote system — not real" })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed], files: [attachment] })
        .catch(() => interaction.followUp({ embeds: [embed], files: [attachment] }));
    } catch (err) {
      console.error("quote error:", err);
      const errorEmbed = new EmbedBuilder()
        .setColor(0xff0000)
        .setTitle(`${E.error} quote failed`)
        .setDescription(`${E.angry} something went wrong: ${String(err.message || err).slice(0, 300)}`);
      return interaction.editReply({ embeds: [errorEmbed] })
        .catch(() => interaction.followUp({ embeds: [errorEmbed] }));
    }
  },
};
