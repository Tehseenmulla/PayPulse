require('dotenv').config();
const mongoose = require('mongoose');

// Tests alag database (paypulse_test) use karte hain, asli data safe rehta hai.
async function connectTestDB() {
  const uri = process.env.MONGO_URI.replace('/paypulse?', '/paypulse_test?');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  // Jitne models load hain, sabke collections aur indexes ready kar do.
  // Transaction ke beech mein collection ya index banna nahi chahiye.
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
}

// Har test se pehle saara data saaf (indexes bache rehte hain)
async function clearDB() {
  const collections = await mongoose.connection.db.collections();
  for (const c of collections) await c.deleteMany({});
}

async function closeDB() {
  await mongoose.disconnect();
}

module.exports = { connectTestDB, clearDB, closeDB };