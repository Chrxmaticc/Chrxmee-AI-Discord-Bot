function requirePool(client) {
  if (!client.pool) throw new Error("casino: PostgreSQL pool is not attached");
  return client.pool;
}

async function ensureWallet(pool, userId) {
  await pool.query(
    "INSERT INTO gamble_wallet (user_id, balance) VALUES ($1, 1000) ON CONFLICT (user_id) DO NOTHING",
    [userId]
  );
}

async function reserve(client, userId, wager, game) {
  const pool = requirePool(client);
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    await ensureWallet(connection, userId);
    const debit = await connection.query(
      "UPDATE gamble_wallet SET balance = balance - $2, wagered = wagered + $2, last_bet_at = NOW() WHERE user_id = $1 AND balance >= $2 RETURNING balance",
      [userId, wager]
    );
    if (!debit.rowCount) {
      const balance = await connection.query("SELECT balance FROM gamble_wallet WHERE user_id = $1", [userId]);
      await connection.query("ROLLBACK");
      return { ok: false, balance: Number(balance.rows[0]?.balance || 0) };
    }
    await connection.query(
      "INSERT INTO economy_transactions (user_id, type, amount, note) VALUES ($1, $2, $3, $4)",
      [userId, `${game}_wager`, wager, `Wager for ${game}`]
    );
    await connection.query("COMMIT");
    return { ok: true, balance: Number(debit.rows[0].balance) };
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

async function settle(client, userId, wager, payout, game) {
  const pool = requirePool(client);
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    const result = await connection.query(
      "UPDATE gamble_wallet SET balance = balance + $2, wins = wins + CASE WHEN $2 > 0 THEN 1 ELSE 0 END, losses = losses + CASE WHEN $2 = 0 THEN 1 ELSE 0 END, biggest_win = GREATEST(biggest_win, $2) WHERE user_id = $1 RETURNING balance",
      [userId, payout]
    );
    if (!result.rowCount) throw new Error("casino wallet disappeared while settling wager");
    await connection.query(
      "INSERT INTO economy_transactions (user_id, type, amount, note) VALUES ($1, $2, $3, $4)",
      [userId, `${game}_settlement`, payout, `Payout for ${game}; wager ${wager}`]
    );
    await connection.query("COMMIT");
    return Number(result.rows[0].balance);
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

async function wager(client, userId, amount, payout, game) {
  const pool = requirePool(client);
  const connection = await pool.connect();
  try {
    await connection.query("BEGIN");
    await ensureWallet(connection, userId);
    const debit = await connection.query(
      "UPDATE gamble_wallet SET balance = balance - $2, wagered = wagered + $2, last_bet_at = NOW() WHERE user_id = $1 AND balance >= $2 RETURNING balance",
      [userId, amount]
    );
    if (!debit.rowCount) {
      const current = await connection.query("SELECT balance FROM gamble_wallet WHERE user_id = $1", [userId]);
      await connection.query("ROLLBACK");
      return { ok: false, balance: Number(current.rows[0]?.balance || 0) };
    }
    const credit = await connection.query(
      "UPDATE gamble_wallet SET balance = balance + $2, wins = wins + CASE WHEN $2 > 0 THEN 1 ELSE 0 END, losses = losses + CASE WHEN $2 = 0 THEN 1 ELSE 0 END, biggest_win = GREATEST(biggest_win, $2) WHERE user_id = $1 RETURNING balance",
      [userId, payout]
    );
    await connection.query(
      "INSERT INTO economy_transactions (user_id, type, amount, note) VALUES ($1, $2, $3, $4), ($1, $5, $6, $7)",
      [userId, `${game}_wager`, amount, `Wager for ${game}`, `${game}_settlement`, payout, `Payout for ${game}`]
    );
    await connection.query("COMMIT");
    return { ok: true, balance: Number(credit.rows[0].balance), payout };
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { reserve, settle, wager };
