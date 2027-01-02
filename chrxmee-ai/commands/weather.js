const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");

const E = {
  ai: "<:Chrxmaticc_AI:1480094799292928132>",
  error: "<:no:1530373946795364362>",
  angry: "<:angry_cry:1526029511882440744>",
};

const ACCENT = 0x7c7ce0;
const ERROR = 0xff3b3b;

function buildWeatherEmbed(city, condition, fields, source) {
  return new EmbedBuilder()
    .setColor(ACCENT)
    .setTitle(`${E.ai} weather · ${city}`)
    .setDescription(`**${condition || "unknown"}**`)
    .addFields(fields)
    .setFooter({ text: `data from ${source}` })
    .setTimestamp();
}

function reply(interaction, embed) {
  return interaction.editReply({ embeds: [embed] }).catch(() => interaction.followUp({ embeds: [embed] }).catch(() => {}));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName("weather")
    .setDescription("get the current weather for a city")
    .addStringOption((option) => option.setName("city").setDescription("the city to check").setRequired(true)),

  async execute(interaction) {
    const isButtonSim = interaction.isButton && interaction.isButton();
    if (!isButtonSim) {
      try { await interaction.deferReply(); } catch {}
    }

    const city = interaction.options.getString("city");

    // ─── API 1: wttr.in ───
    try {
      const res = await fetch(`https://wttr.in/${encodeURIComponent(city)}?format=j1`);
      if (res.ok) {
        const data = await res.json();
        const current = data.current_condition?.[0];
        if (current) {
          const embed = buildWeatherEmbed(
            city,
            current.weatherDesc?.[0]?.value || "unknown",
            [
              { name: "temperature", value: `${current.temp_C}°c · ${current.temp_F}°f`, inline: true },
              { name: "feels like", value: `${current.FeelsLikeC}°c`, inline: true },
              { name: "humidity", value: `${current.humidity}%`, inline: true },
              { name: "wind", value: `${current.windspeedKmph} km/h`, inline: true },
            ],
            "wttr.in"
          );
          return reply(interaction, embed);
        }
      }
    } catch (err) {
      console.warn("weather api 1 failed:", err.message);
    }

    // ─── API 2: Open-Meteo (geocoding + current weather) ───
    try {
      const geoRes = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`);
      if (geoRes.ok) {
        const geoData = await geoRes.json();
        const place = geoData.results?.[0];
        if (place) {
          const { latitude, longitude } = place;
          const weatherRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`);
          if (weatherRes.ok) {
            const weatherData = await weatherRes.json();
            const cw = weatherData.current_weather;
            if (cw) {
              const embed = buildWeatherEmbed(
                place.name || city,
                "current weather",
                [
                  { name: "temperature", value: `${cw.temperature}°c`, inline: true },
                  { name: "wind speed", value: `${cw.windspeed} km/h`, inline: true },
                  { name: "wind direction", value: `${cw.winddirection}°`, inline: true },
                ],
                "open-meteo"
              );
              return reply(interaction, embed);
            }
          }
        }
      }
    } catch (err) {
      console.warn("weather api 2 failed:", err.message);
    }

    // ─── API 3: WeatherAPI (only if key exists) ───
    if (process.env.WEATHER_API_KEY) {
      try {
        const res = await fetch(`https://api.weatherapi.com/v1/current.json?key=${process.env.WEATHER_API_KEY}&q=${encodeURIComponent(city)}`);
        if (res.ok) {
          const data = await res.json();
          const cur = data.current;
          if (cur) {
            const embed = buildWeatherEmbed(
              data.location?.name || city,
              cur.condition?.text || "unknown",
              [
                { name: "temperature", value: `${cur.temp_c}°c · ${cur.temp_f}°f`, inline: true },
                { name: "feels like", value: `${cur.feelslike_c}°c`, inline: true },
                { name: "humidity", value: `${cur.humidity}%`, inline: true },
                { name: "wind", value: `${cur.wind_kph} km/h`, inline: true },
              ],
              "weatherapi"
            );
            return reply(interaction, embed);
          }
        }
      } catch (err) {
        console.warn("weather api 3 failed:", err.message);
      }
    }

    const errorEmbed = new EmbedBuilder()
      .setColor(ERROR)
      .setTitle(`${E.error} could not get weather`)
      .setDescription(`${E.angry} could not find weather for **${city}**. check the spelling or try again.`)
      .setFooter({ text: "all weather sources are down" })
      .setTimestamp();

    return reply(interaction, errorEmbed);
  },
};
