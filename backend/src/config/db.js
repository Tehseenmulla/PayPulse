const mongoose = require('mongoose');

// MongoDB se connect karta hai. Fail hua to error throw karega (server start nahi hoga).
async function connectDB() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is not set in .env');
  await mongoose.connect(uri);
  console.log('MongoDB connected');
}

module.exports = { connectDB };