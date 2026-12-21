FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared ./shared
COPY gateway ./gateway
COPY services ./services
COPY scripts ./scripts
EXPOSE 3000 3001 3002 3003
CMD ["node", "gateway/server.js"]
