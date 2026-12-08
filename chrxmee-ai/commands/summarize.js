const { SlashCommandBuilder } = require("discord.js");
const { stripMassPings, NO_MENTIONS } = require("../utils/mentions");

module.exports = {
  data: new SlashCommandBuilder()
    .setName("summarize")
    .setDescription("Summarize a long piece of text")
    .setContexts([0, 1, 2])
    .setIntegrationTypes([0, 1])
    .addStringOption((option) =>
      option.setName("text").setDescription("The text to summarize").setRequired(true)
    ),
  async execute(interaction) {
    await interaction.deferReply();
    const text = interaction.options.getString("text");

    try {
      const userId = interaction.user.id;
      const starterData = interaction.client.memory.get(userId) || { model: "smart" };
      const userModel = starterData.model || "smart";

      // Fetch custom behavior
      let customPrompt = "";
      const { Client } = require("pg");
      const db = new Client({ connectionString: process.env.DATABASE_URL });
      try {
        await db.connect();
        const customRes = await db.query("SELECT custom_prompt FROM user_interactions WHERE user_id = $1", [userId]);
        if (customRes.rows[0]) customPrompt = customRes.rows[0].custom_prompt;
      } catch (err) { console.error("Summarize DB error:", err); }
      finally { await db.end(); }

      const systemPrompt = customPrompt 
        ? `Summarize the following text concisely. Adhere to this behavior: ${customPrompt}`
        : "Summarize the following text concisely.";

      const models = {
        smart: "llama-3.3-70b-versatile",
        fast: "llama-3.1-8b-instant",
        thinker: "deepseek-r1-distill-llama-70b",
        creative: "llama-3.3-70b-versatile",
        efficient: "llama-3.1-8b-instant",
        visionary: "llama-3.3-70b-versatile",
        analyst: "llama-3.1-8b-instant",
        classic: "llama-3.3-70b-versatile"
      };

      const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: models[userModel] || models.smart,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: text }
          ],
          temperature: 0.5,
        }),
      });

      const data = await response.json();
      let summary = stripMassPings(data.choices[0].message.content || "");
      // message content caps at 2000 chars
      if (summary.length > 1900) summary = summary.slice(0, 1897) + "...";
      await interaction.editReply({ content: `**Summary:**\n${summary}`, allowedMentions: NO_MENTIONS });
    } catch (err) {
      await interaction.editReply("Failed to summarize.");
    }
  },
};