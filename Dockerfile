FROM node:18-alpine
RUN apk add --no-cache --update openssl

WORKDIR /app

COPY package.json ./
COPY .npmrc ./
RUN npm install --loglevel verbose

COPY . .
RUN chmod +x entrypoint.sh
RUN npx prisma generate
RUN npm run build

EXPOSE 3000
ENTRYPOINT ["/app/entrypoint.sh"]
