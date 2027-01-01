const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool } = require('../db');
const { generateToken } = require('../auth');

const router = express.Router();

router.post('/register', async (req, res) => {
  try {
    const { username, email, password } = req.body || {};
    if (!username || !email || !password) {
      return res.status(400).send('Vui lòng nhập đầy đủ thông tin.');
    }

    const existingUser = await pool.query('SELECT id FROM users WHERE username = $1 LIMIT 1', [username]);
    if (existingUser.rows.length > 0) {
      return res.status(400).send('Username is already taken!');
    }

    const existingEmail = await pool.query('SELECT id FROM users WHERE email = $1 LIMIT 1', [email]);
    if (existingEmail.rows.length > 0) {
      return res.status(400).send('Email Address already in use!');
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    await pool.query(
      `INSERT INTO users (id, username, email, password_hash, role, created_at)
       VALUES ($1, $2, $3, $4, 'USER', NOW())`,
      [crypto.randomUUID(), username, email, passwordHash]
    );

    return res.json({ message: 'Đăng ký tài khoản thành công! Vui lòng đăng nhập lại.' });
  } catch (err) {
    console.error('[Auth/Register]', err.message);
    return res.status(500).send('Đăng ký thất bại: ' + err.message);
  }
});

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(401).send('Tên đăng nhập hoặc mật khẩu không chính xác.');
    }

    const result = await pool.query(
      'SELECT id, username, email, password_hash, role FROM users WHERE username = $1 LIMIT 1',
      [username]
    );
    if (result.rows.length === 0) {
      return res.status(401).send('Tên đăng nhập hoặc mật khẩu không chính xác.');
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(String(password), user.password_hash);
    if (!valid) {
      return res.status(401).send('Tên đăng nhập hoặc mật khẩu không chính xác.');
    }

    const token = generateToken(user.username);
    return res.json({
      token,
      username: user.username,
      email: user.email,
      role: user.role || 'USER',
    });
  } catch (err) {
    console.error('[Auth/Login]', err.message);
    return res.status(500).send('Lỗi đăng nhập: ' + err.message);
  }
});

module.exports = router;
