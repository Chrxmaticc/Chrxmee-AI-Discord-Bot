const { scheduler } = require("../cogs/video");

module.exports = {
  name: "clientReady",
  once: true,
  async execute(client) {
    scheduler.start(client);
  },
};
