const jwt = require('jsonwebtoken');
const { pool } = require('./db');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  '9a4f2c8d3e71b5d6e2a8c3f7b9a5e1d2c3b4a5f6e7d8c9b0a1b2c3d4e5f6a7b8';
const JWT_EXPIRATION_MS = parseInt(process.env.JWT_EXPIRATION_MS || '86400000', 10);

function generateToken(username) {
  return jwt.sign({ sub: username }, JWT_SECRET, {
    algorithm: 'HS512',
    expiresIn: Math.floor(JWT_EXPIRATION_MS / 1000),
  });
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET, {
    algorithms: ['HS512', 'HS384', 'HS256'],
  });
}

async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const token = authHeader.slice(7).trim();
    const payload = verifyToken(token);
    const username = payload.sub;
    if (!username) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const result = await pool.query(
      'SELECT id, username, email, role, created_at FROM users WHERE username = $1 LIMIT 1',
      [username]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'User not found' });
    }

    const row = result.rows[0];
    req.user = {
      id: row.id,
      username: row.username,
      email: row.email,
      role: row.role || 'USER',
      createdAt: row.created_at,
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    next();
  });
}

module.exports = {
  generateToken,
  verifyToken,
  requireAuth,
  requireAdmin,
};
