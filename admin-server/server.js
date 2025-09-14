require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const adminRoutes = require('./routes/adminRoutes');

const app = express();
const server = http.createServer(app);

// Socket.IO for real-time admin updates
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// Middleware
app.use(express.json());
app.use(cors({
  origin: "*",
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning']
}));

// 🔥 FIXED PATH - SERVE FRONTEND FILES
app.use(express.static(path.join(__dirname, '../botalsepaisa_hub/docs')));

// Connect to MongoDB
const mongoURI = process.env.MONGO_URI || 'mongodb://localhost:27017/botalsepaisa';
mongoose.connect(mongoURI)
  .then(() => console.log('✅ Admin Server: MongoDB connected'))
  .catch(err => console.error('❌ MongoDB error:', err));

// Make io available in routes
app.use((req, res, next) => {
  req.io = io;
  next();
});

// API Routes
app.use('/api/admin', adminRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    server: 'BotalSePaisa Admin Server',
    timestamp: new Date().toISOString(),
    mongodb: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    frontend: 'serving from ../botalsepaisa_hub/docs'
  });
});

// 🔥 FIXED PATHS - SERVE FRONTEND ROUTES
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../botalsepaisa_hub/docs/index.html'));
});

app.get('/dashboard.html', (req, res) => {
  res.sendFile(path.join(__dirname, '../botalsepaisa_hub/docs/dashboard.html'));
});

app.get('/qr.html', (req, res) => {
  res.sendFile(path.join(__dirname, '../botalsepaisa_hub/docs/qr.html'));
});

app.get('/admin.html', (req, res) => {
  res.sendFile(path.join(__dirname, '../botalsepaisa_hub/docs/admin.html'));
});

// Socket.IO for admin dashboard
io.on('connection', (socket) => {
  console.log('👨‍💼 Admin connected:', socket.id);
  
  socket.on('join-admin-room', () => {
    socket.join('admin-room');
    console.log('Admin joined admin room');
  });
  
  socket.on('disconnect', () => {
    console.log('👨‍💼 Admin disconnected:', socket.id);
  });
});

// Start server
const PORT = process.env.PORT || 6000;
server.listen(PORT, () => {
  console.log(`🚀 Admin Server running on port ${PORT}`);
  console.log(`📊 Frontend: http://localhost:${PORT}`);
  console.log(`📊 Dashboard: http://localhost:${PORT}/dashboard.html`);
  console.log(`📱 QR Scanner: http://localhost:${PORT}/qr.html`);
  console.log(`🔗 Health Check: http://localhost:${PORT}/health`);
  console.log(`🔗 API Base: http://localhost:${PORT}/api/admin`);
});

module.exports = { app, server, io };
