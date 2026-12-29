# Base image: Node ka LTS version, chhota (slim) size
FROM node:22-slim

# Container ke andar kaam karne ka folder
WORKDIR /app

# Pehle sirf package files copy karte hain.
# Isse Docker dependencies ka layer cache kar leta hai:
# code badalne pe npm install dobara nahi chalta.
COPY package*.json ./

# npm ci = package-lock.json ke exact versions install karta hai (repeatable).
# --omit=dev = jest/supertest jaisi dev tools production image mein nahi.
RUN npm ci --omit=dev

# Ab apna source code
COPY src ./src

ENV NODE_ENV=production

# Sirf documentation ke liye: app is port pe sunta hai
EXPOSE 5001

CMD ["node", "src/server.js"]