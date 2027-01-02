// commands/owner.js — every owner-only tool in one command.
// dev god mode · server control (list/leave/blacklist/whitelist) · global swear filter · bot profile.

const { SlashCommandBuilder, EmbedBuilder, AttachmentBuilder, ActivityType } = require("discord.js");
const { exec } = require("child_process");
const util = require("util");
const fs = require("fs/promises");
const path = require("path");
const os = require("os");

const execAsync = util.promisify(exec);

const E = {
  success: "<:Verified_Icon:1527194184841167010>",
  error: "<:no:1530373946795364362>",
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  angry: "<:angry_cry:1526029511882440744>",
  crown: "<:Holographic_owner_crown:1527401510487461969>",
  sneaky: "<:sneaky:1527401423690792970>",
};

const FALLBACK_OWNERS = ["902685494247325776", "954709865698312213"];
const GLOBAL_GUILD_ID = "0";

function ownerIds() {
  const ids = new Set(FALLBACK_OWNERS);
  for (const v of [process.env.OWNER_ID, process.env.OWNER_ID2, ...(process.env.OWNER_IDS || "").split(",")]) {
    if (v && String(v).trim()) ids.add(String(v).trim());
  }
  return [...ids];
}

function isOwner(userId) {
  return ownerIds().includes(String(userId));
}

function formatBytes(bytes) {
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

async function sendOutput(interaction, title, text, isError = false) {
  const cleanText = String(text || "No output").trim();

  if (cleanText.length > 1900) {
    const buffer = Buffer.from(cleanText, "utf-8");
    const attachment = new AttachmentBuilder(buffer, { name: "output.txt" });
    return interaction.editReply({
      content: isError ? `❌ **${title}** (too long, attached)` : `✅ **${title}** (too long, attached)`,
      files: [attachment],
    });
  }

  const embed = new EmbedBuilder()
    .setColor(isError ? 0xff4444 : 0x57F287)
    .setTitle(title)
    .setDescription(`\`\`\`\n${cleanText}\n\`\`\``)
    .setFooter({ text: "chromed god mode" });

  return interaction.editReply({ embeds: [embed] });
}

/* ═══════════════════════════════════════════════════════════════
   DEV
   ═══════════════════════════════════════════════════════════════ */

async function handleDev(interaction, client, sub) {
  await interaction.deferReply();

  if (sub === "shell") {
    const cmd = interaction.options.getString("command");
    try {
      const { stdout, stderr } = await execAsync(cmd, { cwd: path.join(__dirname, ".."), timeout: 15000 });
      if (stderr && !stdout) return sendOutput(interaction, `Shell: ${cmd}`, stderr, true);
      return sendOutput(interaction, `Shell: ${cmd}`, stdout + (stderr ? `\n\nSTDERR:\n${stderr}` : ""));
    } catch (err) {
      return sendOutput(interaction, `Shell Error: ${cmd}`, err.message, true);
    }
  }

  if (sub === "eval") {
    const code = interaction.options.getString("code");
    try {
      let evaled = await eval(`(async () => { ${code} })()`);
      if (typeof evaled !== "string") evaled = util.inspect(evaled, { depth: 2 });
      return sendOutput(interaction, "Eval Result", evaled);
    } catch (err) {
      return sendOutput(interaction, "Eval Error", err.stack || err.message, true);
    }
  }

  if (sub === "sql") {
    const query = interaction.options.getString("query");
    try {
      const res = await client.pool.query(query);
      const output = res.rows.length > 0
        ? JSON.stringify(res.rows, null, 2)
        : `Query OK. Rows affected: ${res.rowCount}`;
      return sendOutput(interaction, "SQL Result", output);
    } catch (err) {
      return sendOutput(interaction, "SQL Error", err.message, true);
    }
  }

  if (sub === "file") {
    const action = interaction.options.getString("action");
    const content = interaction.options.getString("content");
    const targetPath = path.resolve(path.join(__dirname, ".."), interaction.options.getString("path"));

    try {
      if (action === "list") {
        const files = await fs.readdir(targetPath);
        return sendOutput(interaction, `Directory: ${targetPath}`, files.join("\n") || "Empty directory");
      }
      if (action === "read") {
        const fileContent = await fs.readFile(targetPath, "utf-8");
        return sendOutput(interaction, `File: ${targetPath}`, fileContent);
      }
      if (action === "write") {
        if (!content) return interaction.editReply("❌ you must provide `content` to write.");
        await fs.writeFile(targetPath, content, "utf-8");
        return sendOutput(interaction, "File Write", `Successfully wrote to ${targetPath}`);
      }
      if (action === "delete") {
        await fs.unlink(targetPath);
        return sendOutput(interaction, "File Delete", `Successfully deleted ${targetPath}`);
      }
    } catch (err) {
      return sendOutput(interaction, "File System Error", err.message, true);
    }
  }

  if (sub === "stats") {
    const uptime = process.uptime();
    const days = Math.floor(uptime / 86400);
    const hours = Math.floor((uptime % 86400) / 3600);
    const mins = Math.floor((uptime % 3600) / 60);

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const cpu = os.loadavg()[0].toFixed(2);

    const embed = new EmbedBuilder()
      .setColor(0x7c7ce0)
      .setTitle("⚙️ System & Bot Stats")
      .addFields(
        { name: "Uptime", value: `${days}d ${hours}h ${mins}m`, inline: true },
        { name: "Ping", value: `${client.ws.ping}ms`, inline: true },
        { name: "Guilds", value: `${client.guilds.cache.size}`, inline: true },
        { name: "RAM (System)", value: `${formatBytes(usedMem)} / ${formatBytes(totalMem)}`, inline: true },
        { name: "RAM (Node)", value: `${formatBytes(process.memoryUsage().rss)}`, inline: true },
        { name: "CPU Load (1m)", value: `${cpu}`, inline: true },
        { name: "Node Version", value: process.version, inline: true },
        { name: "Platform", value: os.platform(), inline: true }
      );
    return interaction.editReply({ embeds: [embed] });
  }

  if (sub === "reload") {
    const cmdName = interaction.options.getString("command").toLowerCase();
    const cmdPath = path.join(__dirname, `${cmdName}.js`);
    try {
      delete require.cache[require.resolve(cmdPath)];
      const newCmd = require(cmdPath);
      client.commands.set(newCmd.data.name, newCmd);
      return sendOutput(interaction, "Hot Reload", `Successfully reloaded \`${cmdName}.js\`!`);
    } catch (err) {
      return sendOutput(interaction, "Reload Error", err.message, true);
    }
  }

  if (sub === "presence") {
    const status = interaction.options.getString("status");
    const text = interaction.options.getString("text");
    const type = interaction.options.getString("type") || "playing";

    const types = {
      playing: ActivityType.Playing,
      watching: ActivityType.Watching,
      listening: ActivityType.Listening,
      competing: ActivityType.Competing,
    };

    client.user.setPresence({
      status,
      activities: [{ name: text, type: types[type] }],
    });
    return sendOutput(interaction, "Presence Updated", `Status: ${status}\nActivity: ${type} ${text}`);
  }

  if (sub === "say") {
    const channel = interaction.options.getChannel("channel") || interaction.channel;
    const text = interaction.options.getString("text");
    try {
      await channel.send({ content: text, allowedMentions: { parse: ["users"], repliedUser: false } });
      const deleted = await interaction.deleteReply().then(() => true).catch(() => false);
      if (!deleted) await interaction.editReply({ content: "-# sent." }).catch(() => {});
    } catch (err) {
      return interaction.editReply({ content: `${E.error} could not send: ${String(err.message || err).slice(0, 180)}` }).catch(() => {});
    }
    return;
  }

  if (sub === "dm") {
    const user = interaction.options.getUser("user");
    const text = interaction.options.getString("text");
    try {
      await user.send(text);
      return interaction.editReply(`✅ Sent DM to ${user.tag}.`);
    } catch (err) {
      return interaction.editReply(`❌ Failed to DM: ${err.message}`);
    }
  }

  if (sub === "shutdown") {
    await sendOutput(interaction, "Shutdown", "shutting down chromed. goodbye.");
    process.exit(0);
  }

  if (sub === "restart") {
    await sendOutput(interaction, "Restart", "restarting chromed... (make sure your host auto-restarts, like pm2 or systemd)");
    process.exit(1);
  }
}

/* ═══════════════════════════════════════════════════════════════
   SERVER CONTROL
   ═══════════════════════════════════════════════════════════════ */

async function handleServer(interaction, client, sub) {
  const pool = client.pool;

  if (sub === "list") {
    await interaction.deferReply({ ephemeral: true });
    const guilds = client.guilds.cache;
    const invites = [];
    const failed = [];

    for (const [id, guild] of guilds) {
      try {
        const textChannel = guild.channels.cache.find(c => c.type === 0 && c.permissionsFor(guild.members.me).has("CreateInstantInvite"));
        if (!textChannel) {
          failed.push(`❌ ${guild.name} — No valid channel`);
          continue;
        }
        const invite = await guild.invites.create(textChannel.id, {
          maxAge: 86400,
          maxUses: 1,
          reason: "Owner inspection",
        });
        invites.push(`**${guild.name}**\nhttps://discord.gg/${invite.code}\n`);
      } catch (err) {
        failed.push(`❌ ${guild.name} — ${err.message}`);
      }
    }

    const embed = new EmbedBuilder()
      .setTitle(`🔍 Server Invites (${invites.length}/${guilds.size})`)
      .setColor(0x9146ff)
      .setFooter({ text: "chrxmaticc ai — owner inspection" });

    embed.setDescription(invites.length ? invites.join("\n") : "No invites generated.");
    if (failed.length) embed.addFields({ name: "Failed", value: failed.join("\n").slice(0, 1024) });

    try {
      await interaction.user.send({ embeds: [embed] });
      await interaction.editReply("✅ Check your DMs for the invite list.");
    } catch {
      await interaction.editReply("❌ I couldn't DM you. Make sure your DMs are open.");
    }
    return;
  }

  if (sub === "leave") {
    await interaction.deferReply();
    const guildId = interaction.options.getString("guild_id");
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} not found`).setDescription(`${E.angry} chromed isn't in a server with that id.`)] });
    }
    try {
      const guildName = guild.name;
      await guild.leave();
      return interaction.editReply({
        embeds: [new EmbedBuilder().setColor(0x7c7ce0).setTitle(`${E.success} left server`).setDescription(`${E.sneaky} chromed has left **${guildName}** (${guildId}).`).setFooter({ text: "goodbye" }).setTimestamp()],
      });
    } catch (err) {
      console.error("leave command error:", err);
      return interaction.editReply({ embeds: [new EmbedBuilder().setColor(0xff0000).setTitle(`${E.error} failed to leave`).setDescription(`${E.angry} ${err.message}`)] });
    }
  }

  if (sub === "blacklist-user" || sub === "blacklist-server" || sub === "blacklist-both") {
    const reason = interaction.options.getString("reason") || "no reason provided";
    if (sub === "blacklist-user" || sub === "blacklist-both") {
      const user = interaction.options.getUser("user");
      await pool.query(
        `INSERT INTO user_blacklist (user_id, reason) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET reason = $2`,
        [user.id, reason]
      );
      if (sub === "blacklist-user") {
        return interaction.reply({ embeds: [new EmbedBuilder().setColor(0xff0000).setDescription(`${E.success} blacklisted **${user.username}** globally. reason: ${reason}`)] });
      }
    }
    const serverId = interaction.options.getString("server_id");
    await pool.query(
      `INSERT INTO server_blacklist (guild_id, reason) VALUES ($1, $2)
       ON CONFLICT (guild_id) DO UPDATE SET reason = $2`,
      [serverId, reason]
    );
    if (sub === "blacklist-server") {
      return interaction.reply({ embeds: [new EmbedBuilder().setColor(0xff0000).setDescription(`${E.success} blacklisted server **${serverId}**. reason: ${reason}`)] });
    }
    const user = interaction.options.getUser("user");
    return interaction.reply({ embeds: [new EmbedBuilder().setColor(0xff0000).setDescription(`${E.success} blacklisted both **${user.username}** and server **${serverId}**. reason: ${reason}`)] });
  }

  if (sub === "whitelist-user") {
    const user = interaction.options.getUser("user");
    await pool.query(
      `INSERT INTO user_whitelist (user_id) VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [user.id]
    );
    return interaction.reply({ embeds: [new EmbedBuilder().setColor(0x00ff00).setDescription(`${E.success} whitelisted **${user.username}**.`)] });
  }

  if (sub === "whitelist-server") {
    const serverId = interaction.options.getString("server_id");
    await pool.query(
      `INSERT INTO server_whitelist (guild_id) VALUES ($1)
       ON CONFLICT (guild_id) DO NOTHING`,
      [serverId]
    );
    return interaction.reply({ embeds: [new EmbedBuilder().setColor(0x00ff00).setDescription(`${E.success} whitelisted server **${serverId}**.`)] });
  }
}

/* ═══════════════════════════════════════════════════════════════
   GLOBAL SWEAR FILTER
   ═══════════════════════════════════════════════════════════════ */

async function handleGlobal(interaction, client, sub) {
  const pool = client.pool;

  if (sub === "swearblock-enable") {
    await pool.query(
      `INSERT INTO swear_block (guild_id, enabled) VALUES ($1, TRUE)
       ON CONFLICT (guild_id) DO UPDATE SET enabled = TRUE`,
      [GLOBAL_GUILD_ID]
    );
    return interaction.reply({ content: `${E.success} Global swear block **enabled**.`, ephemeral: true });
  }

  if (sub === "swearblock-disable") {
    await pool.query(`UPDATE swear_block SET enabled = FALSE WHERE guild_id = $1`, [GLOBAL_GUILD_ID]);
    return interaction.reply({ content: `${E.success} Global swear block **disabled**.`, ephemeral: true });
  }

  if (sub === "swearblock-add") {
    const word = interaction.options.getString("word").toLowerCase().trim();
    await pool.query(
      `INSERT INTO swear_block (guild_id, enabled, words) VALUES ($1, FALSE, ARRAY[$2]::TEXT[])
       ON CONFLICT (guild_id) DO UPDATE SET words = array_append(swear_block.words, $2)`,
      [GLOBAL_GUILD_ID, word]
    );
    return interaction.reply({ content: `${E.success} Added \`${word}\` to the global blocklist.`, ephemeral: true });
  }

  if (sub === "swearblock-remove") {
    const word = interaction.options.getString("word").toLowerCase().trim();
    await pool.query(
      `UPDATE swear_block SET words = array_remove(words, $2) WHERE guild_id = $1`,
      [GLOBAL_GUILD_ID, word]
    );
    return interaction.reply({ content: `${E.success} Removed \`${word}\` from the global blocklist.`, ephemeral: true });
  }

  if (sub === "swearblock-list") {
    const res = await pool.query(`SELECT words FROM swear_block WHERE guild_id = $1`, [GLOBAL_GUILD_ID]);
    const words = res.rows[0]?.words || [];
    const embed = new EmbedBuilder()
      .setColor(0x7c7ce0)
      .setTitle(`${E.ai} Global Blocked Words`)
      .setDescription(words.length ? words.map(w => `\`${w}\``).join(", ") : "No words blocked yet.")
      .setFooter({ text: "Chrxmaticc AI · 炫克人工智能" });
    return interaction.reply({ embeds: [embed], ephemeral: true });
  }
}

/* ═══════════════════════════════════════════════════════════════
   BOT PROFILE (old force-customize)
   ═══════════════════════════════════════════════════════════════ */

async function handleBot(interaction, client, sub) {
  await interaction.deferReply();
  const results = [];
  const pool = client.pool;
  const botProfile = require("../utils/botProfile");

  async function download(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  async function saveAvatar(buffer, label) {
    await client.user.setAvatar(buffer);
    if (typeof client.user.fetch === "function") await client.user.fetch(true).catch(() => {});
    await botProfile.saveProfile(pool, {
      avatarData: botProfile.toDataUri(buffer),
      avatarHash: client.user.avatar || "applied",
    });
    results.push(`✅ ${label} updated and saved`);
  }

  async function changePfp(attachment) {
    if (!attachment) return;
    const buffer = await download(attachment.url);
    await saveAvatar(buffer, "PFP");
  }

  async function changePfpUrl(url) {
    const buffer = await download(url);
    await saveAvatar(buffer, "PFP (URL)");
  }

  async function changeBanner(attachment) {
    if (!attachment) return;
    const buffer = await download(attachment.url);
    await client.user.setBanner(buffer);
    if (typeof client.user.fetch === "function") await client.user.fetch(true).catch(() => {});
    await botProfile.saveProfile(pool, {
      bannerData: botProfile.toDataUri(buffer),
      bannerHash: client.user.banner || "applied",
    });
    results.push("✅ Banner updated and saved");
  }

  async function changeBio(text) {
    if (!text) return;
    await client.rest.patch("/users/@me", { body: { bio: text } });
    await botProfile.saveProfile(pool, { bio: text });
    results.push("✅ Bio updated and saved");
  }

  async function changeUsername(name) {
    if (!name) return;
    await client.user.setUsername(name);
    await botProfile.saveProfile(pool, { username: name });
    results.push(`✅ Username → **${name}** (saved)`);
  }

  async function changeStatus(text) {
    if (!text) return;
    client.user.setPresence(botProfile.statusPresence(text));
    await botProfile.saveProfile(pool, { status: text });
    results.push(`✅ Status → "${text}" (saved)`);
  }

  try {
    if (sub === "pfp") await changePfp(interaction.options.getAttachment("image"));
    if (sub === "banner") await changeBanner(interaction.options.getAttachment("image"));
    if (sub === "bio") await changeBio(interaction.options.getString("text"));
    if (sub === "username") await changeUsername(interaction.options.getString("name"));
    if (sub === "status") await changeStatus(interaction.options.getString("text"));
    if (sub === "avatar-url") await changePfpUrl(interaction.options.getString("url"));

    if (sub === "all") {
      await changePfp(interaction.options.getAttachment("pfp"));
      await changeBanner(interaction.options.getAttachment("banner"));
      await changeBio(interaction.options.getString("bio"));
      await changeUsername(interaction.options.getString("username"));
      await changeStatus(interaction.options.getString("status"));
    }

    if (sub === "reset") {
      const what = interaction.options.getString("what") || "all";
      await botProfile.clearProfile(pool, what);
      results.push(`✅ Saved ${what === "all" ? "profile customization" : what} cleared`);
    }

    const embed = new EmbedBuilder()
      .setTitle("🔧 Force Customize Results")
      .setDescription((results.join("\n") || "Nothing changed — provide at least one option.") + "\n\n-# saved fields are applied again on every restart. use `/owner bot reset` to clear them.")
      .setColor(0x00ff00)
      .setFooter({ text: "chrxmaticc ai — owner override" });

    await interaction.editReply({ embeds: [embed] });
  } catch (err) {
    results.push(`❌ Error: ${err.message}`);
    const embed = new EmbedBuilder()
      .setTitle("🔧 Force Customize Results")
      .setDescription(results.join("\n"))
      .setColor(0xff0000);
    await interaction.editReply({ embeds: [embed] });
  }
}

/* ═══════════════════════════════════════════════════════════════
   COMMAND
   ═══════════════════════════════════════════════════════════════ */

module.exports = {
  data: new SlashCommandBuilder()
    .setName("owner")
    .setDescription("bot owner only — dev tools, server control, global filters and bot customization")
    .setDMPermission(false)

    .addSubcommandGroup(g =>
      g.setName("dev").setDescription("dev god mode")
        .addSubcommand(s =>
          s.setName("shell").setDescription("execute a shell command")
            .addStringOption(o => o.setName("command").setDescription("the command to run").setRequired(true)))
        .addSubcommand(s =>
          s.setName("eval").setDescription("evaluate raw javascript")
            .addStringOption(o => o.setName("code").setDescription("js code to run").setRequired(true)))
        .addSubcommand(s =>
          s.setName("sql").setDescription("run a raw postgres query")
            .addStringOption(o => o.setName("query").setDescription("SQL query").setRequired(true)))
        .addSubcommand(s =>
          s.setName("file").setDescription("read, write, or list files")
            .addStringOption(o => o.setName("action").setDescription("read, write, delete or list").setRequired(true)
              .addChoices(
                { name: "read", value: "read" },
                { name: "write", value: "write" },
                { name: "delete", value: "delete" },
                { name: "list", value: "list" }
              ))
            .addStringOption(o => o.setName("path").setDescription("file or directory path").setRequired(true))
            .addStringOption(o => o.setName("content").setDescription("content to write (required for 'write')").setRequired(false)))
        .addSubcommand(s => s.setName("stats").setDescription("view system and bot stats"))
        .addSubcommand(s =>
          s.setName("reload").setDescription("hot-reload a command without restarting")
            .addStringOption(o => o.setName("command").setDescription("command name to reload (e.g. 'music')").setRequired(true)))
        .addSubcommand(s =>
          s.setName("presence").setDescription("change bot status")
            .addStringOption(o => o.setName("status").setDescription("online, idle, dnd, invisible").setRequired(true)
              .addChoices(
                { name: "online", value: "online" },
                { name: "idle", value: "idle" },
                { name: "dnd", value: "dnd" },
                { name: "invisible", value: "invisible" }
              ))
            .addStringOption(o => o.setName("text").setDescription("the activity text").setRequired(true))
            .addStringOption(o => o.setName("type").setDescription("activity type").setRequired(false)
              .addChoices(
                { name: "playing", value: "playing" },
                { name: "watching", value: "watching" },
                { name: "listening", value: "listening" },
                { name: "competing", value: "competing" }
              )))
        .addSubcommand(s =>
          s.setName("say").setDescription("make chromed say something in a channel")
            .addChannelOption(o => o.setName("channel").setDescription("where to say it (default: this channel)").setRequired(false))
            .addStringOption(o => o.setName("text").setDescription("what to say").setRequired(true)))
        .addSubcommand(s =>
          s.setName("dm").setDescription("make chromed dm a user")
            .addUserOption(o => o.setName("user").setDescription("who to dm").setRequired(true))
            .addStringOption(o => o.setName("text").setDescription("what to say").setRequired(true)))
        .addSubcommand(s => s.setName("shutdown").setDescription("kill the bot process"))
        .addSubcommand(s => s.setName("restart").setDescription("restart the bot (requires process manager)"))
    )

    .addSubcommandGroup(g =>
      g.setName("server").setDescription("server control: invite list, leave, blacklist, whitelist")
        .addSubcommand(s => s.setName("list").setDescription("get invite links to all servers the bot is in (sent to your DMs)"))
        .addSubcommand(s =>
          s.setName("leave").setDescription("make chromed leave a server")
            .addStringOption(o => o.setName("guild_id").setDescription("server id to leave").setRequired(true)))
        .addSubcommand(s =>
          s.setName("blacklist-user").setDescription("blacklist a user globally")
            .addUserOption(o => o.setName("user").setDescription("user to blacklist").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("reason").setRequired(false)))
        .addSubcommand(s =>
          s.setName("blacklist-server").setDescription("blacklist a server globally")
            .addStringOption(o => o.setName("server_id").setDescription("server id to blacklist").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("reason").setRequired(false)))
        .addSubcommand(s =>
          s.setName("blacklist-both").setDescription("blacklist both a user and a server")
            .addUserOption(o => o.setName("user").setDescription("user to blacklist").setRequired(true))
            .addStringOption(o => o.setName("server_id").setDescription("server id to blacklist").setRequired(true))
            .addStringOption(o => o.setName("reason").setDescription("reason").setRequired(false)))
        .addSubcommand(s =>
          s.setName("whitelist-user").setDescription("whitelist a user")
            .addUserOption(o => o.setName("user").setDescription("user to whitelist").setRequired(true)))
        .addSubcommand(s =>
          s.setName("whitelist-server").setDescription("whitelist a server")
            .addStringOption(o => o.setName("server_id").setDescription("server id to whitelist").setRequired(true)))
    )

    .addSubcommandGroup(g =>
      g.setName("global").setDescription("global swear word filter")
        .addSubcommand(s => s.setName("swearblock-enable").setDescription("turn on the global filter"))
        .addSubcommand(s => s.setName("swearblock-disable").setDescription("turn off the global filter"))
        .addSubcommand(s =>
          s.setName("swearblock-add").setDescription("add a word to the global blocklist")
            .addStringOption(o => o.setName("word").setDescription("word to block").setRequired(true)))
        .addSubcommand(s =>
          s.setName("swearblock-remove").setDescription("remove a word from the global blocklist")
            .addStringOption(o => o.setName("word").setDescription("word to remove").setRequired(true)))
        .addSubcommand(s => s.setName("swearblock-list").setDescription("show the global blocked words"))
    )

    .addSubcommandGroup(g =>
      g.setName("bot").setDescription("change the bot's own profile (saved across restarts)")
        .addSubcommand(s =>
          s.setName("pfp").setDescription("force change PFP")
            .addAttachmentOption(o => o.setName("image").setDescription("new PFP").setRequired(true)))
        .addSubcommand(s =>
          s.setName("banner").setDescription("force change banner")
            .addAttachmentOption(o => o.setName("image").setDescription("new banner").setRequired(true)))
        .addSubcommand(s =>
          s.setName("bio").setDescription("force change bio")
            .addStringOption(o => o.setName("text").setDescription("new bio").setRequired(true).setMaxLength(190)))
        .addSubcommand(s =>
          s.setName("username").setDescription("force change username")
            .addStringOption(o => o.setName("name").setDescription("new username").setRequired(true).setMaxLength(32)))
        .addSubcommand(s =>
          s.setName("status").setDescription("force change streaming status text")
            .addStringOption(o => o.setName("text").setDescription("new status text").setRequired(true)))
        .addSubcommand(s =>
          s.setName("avatar-url").setDescription("force change PFP from a URL")
            .addStringOption(o => o.setName("url").setDescription("direct image URL").setRequired(true)))
        .addSubcommand(s =>
          s.setName("all").setDescription("change everything at once")
            .addAttachmentOption(o => o.setName("pfp").setDescription("new PFP").setRequired(false))
            .addAttachmentOption(o => o.setName("banner").setDescription("new banner").setRequired(false))
            .addStringOption(o => o.setName("bio").setDescription("new bio").setRequired(false).setMaxLength(190))
            .addStringOption(o => o.setName("username").setDescription("new username").setRequired(false).setMaxLength(32))
            .addStringOption(o => o.setName("status").setDescription("new status text").setRequired(false)))
        .addSubcommand(s =>
          s.setName("reset").setDescription("clear saved force-customize profile fields")
            .addStringOption(o => o.setName("what").setDescription("what to reset").setRequired(true)
              .addChoices(
                { name: "Avatar", value: "avatar" },
                { name: "Banner", value: "banner" },
                { name: "Bio", value: "bio" },
                { name: "Username", value: "username" },
                { name: "Status", value: "status" },
                { name: "Everything", value: "all" }
              )))
    ),

  async execute(interaction, client) {
    if (!isOwner(interaction.user.id)) {
      return interaction.reply({ content: `${E.error} you are not my owner.`, ephemeral: true });
    }

    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand(true);

    if (group === "dev") return handleDev(interaction, client, sub);
    if (group === "server") return handleServer(interaction, client, sub);
    if (group === "global") return handleGlobal(interaction, client, sub);
    if (group === "bot") return handleBot(interaction, client, sub);
  },
};
