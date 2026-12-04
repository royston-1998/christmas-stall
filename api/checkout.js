import jwt from 'jsonwebtoken';
import { getDoc } from './_sheets.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    return res.status(500).json({ error: 'Server misconfigured: JWT_SECRET is not set' });
  }

  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!token || token === 'null' || token === 'undefined') {
    return res.status(401).json({ error: 'Missing auth token. Please log out and log in again.' });
  }

  try {
    jwt.verify(token, secret);
  } catch (err) {
    return res.status(401).json({
      error: `Unauthorized: ${err.name} - ${err.message}`,
    });
  }

  const { cart, customerName } = req.body || {};
  if (!Array.isArray(cart) || cart.length === 0) {
    return res.status(400).json({ error: 'Cart is empty' });
  }

  try {
    const doc = await getDoc();
    const invSheet = doc.sheetsByTitle['Inventory'];
    const logSheet = doc.sheetsByTitle['SalesLog'];

    if (!invSheet) {
      return res.status(500).json({ error: 'Inventory sheet not found' });
    }
    if (!logSheet) {
      return res.status(500).json({ error: 'SalesLog sheet not found' });
    }

    const rows = await invSheet.getRows();
    const rowById = new Map(rows.map((r) => [String(r.get('id')).trim(), r]));

    const updates = [];
    const summaryParts = [];
    let totalItems = 0;
    let totalValue = 0;

    // 1. Validate all items first before mutating any sheet rows
    for (const item of cart) {
      const idKey = String(item.id).trim();
      const qty = Math.max(0, Number(item.qty) || 0);
      if (qty <= 0) continue;

      const row = rowById.get(idKey);
      if (!row) {
        return res.status(400).json({ error: `Item not found: ${item.id}` });
      }

      const currentStock = Math.max(0, Number(row.get('stock')) || 0);
      if (currentStock < qty) {
        return res.status(400).json({
          error: `Not enough stock for ${row.get('name')} (${currentStock} left)`,
        });
      }

      const price = Number(row.get('price')) || 0;
      updates.push({ row, nextStock: currentStock - qty });
      summaryParts.push(`${qty}x ${row.get('name')}`);
      totalItems += qty;
      totalValue += price * qty;
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid quantities in cart' });
    }

    // 2. Apply stock updates in batches of 5 to avoid Google Sheets write rate limits
    const BATCH_SIZE = 5;
    for (let i = 0; i < updates.length; i += BATCH_SIZE) {
      const batch = updates.slice(i, i + BATCH_SIZE);
      for (const { row, nextStock } of batch) {
        row.set('stock', nextStock);
      }
      await Promise.all(batch.map(({ row }) => row.save()));

      if (i + BATCH_SIZE < updates.length) {
        await sleep(250);
      }
    }

    const istTimestamp = new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });

    const cleanName = customerName?.trim();
    await logSheet.addRow({
      timestamp: istTimestamp,
      customer_name: cleanName || 'Walk-in',
      items_summary: summaryParts.join(', '),
      total_items: totalItems,
      total_value: totalValue,
    });

    return res.status(200).json({
      message: `Hi ${cleanName || 'there'}, thank you for shopping!`,
    });
  } catch (err) {
    console.error('CHECKOUT ERROR:', err);
    return res.status(500).json({
      error: err?.message || 'Checkout failed',
    });
  }
}
