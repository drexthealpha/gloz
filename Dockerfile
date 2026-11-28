# The Gloz server, for any host that runs a container (Render's free plan for the public demo).
# Keys come from the host's environment, never from this image.
FROM node:24-slim
WORKDIR /gloz
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY app/src ./app/src
COPY shared ./shared
# Speech goes to a hosted Whisper (OpenAI or NEAR AI) instead of the 700 MB local model, so 512 MB is enough.
ENV PORT=8080 GLOZ_DATA=/data GLOZ_STT_LOCAL=0
EXPOSE 8080
# Keys can also come from a .env kept in Render's Secret Files (/etc/secrets/.env); it is never in the image or the repo.
CMD ["node", "--env-file-if-exists=/etc/secrets/.env", "server/index.mjs"]
