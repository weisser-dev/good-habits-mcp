FROM node:22-alpine
ENV NODE_ENV=production GOOD_HABITS_HOME=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY public ./public
COPY skills ./skills
RUN ln -s /app/src/cli.js /usr/local/bin/good-habits && mkdir -m 700 /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4664
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --start-interval=1s CMD wget -qO- http://127.0.0.1:4664/health || exit 1
ENTRYPOINT ["good-habits"]
CMD ["serve", "--host", "0.0.0.0"]
