module.exports = {
  name: "ready",
  once: true,
  async execute(client) {
    // initialize snipe maps without clearing anything already stored
    if (!client.snipes) client.snipes = new Map();          // deleted messages
    if (!client.editSnipes) client.editSnipes = new Map();  // edited messages
    if (!client.reactionSnipes) client.reactionSnipes = new Map(); // reaction removals

    console.log(" snipe tracker initialized");
  },
};
